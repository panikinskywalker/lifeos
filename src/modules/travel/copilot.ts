import { brainSettings, type BrainModel, type BrainSource } from '@core/brain';
import { recordUsage } from '@core/ai/routing';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import type { OutingData, OutingKind, TripData } from './types';
import { daysToStart, isoOf, linkedTo, norm } from './trips';
import { addToLine, ensureStop, nightsOf, stopSpan, stopsOf } from './stops';
import { addThing, thingsOf, thingStatus, type ThingStatus } from './outings';
import { checklistOf, isDone, notesOf, type TaskLike } from './prep';
import { tripBills } from './money';

/**
 * The trip copilot (the trip template, JP-Copilot): a question about the trip
 * answered by Claude through the app's brain, with the user's key and inside
 * the brain's daily budget, logged in Sent to Claude like every call. What
 * leaves is the trip as plain records (stops and nights, stays and journeys,
 * things to do, the checklist and notes, the expenses), each with a short key;
 * never a booking reference, a mail or a phone number. Claude may propose
 * changes (add a thing to do, a Task, a note, an expense; tick a Task; set a
 * stay's check-in); nothing is saved until you press Save to the trip, and
 * that has an Undo.
 */

export const COPILOT_SYSTEM = `You are the trip copilot inside LifeOS, a personal app on one person's phone. They are planning or on a trip with friends. You get the trip as records (each with a short key like s1, t4) and their question. Answer from the records and general travel knowledge.

How to answer:
- reply: 1 to 4 short sentences, plain and warm, British English. No greetings, no emoji, no exclamation marks, never an em dash (use a colon or a comma). Lead with the answer. Use the records' own names, days and amounts.
- changes: only when the question asks for something to be added, planned, ticked or noted, or when one obvious change would help. Each change is one of:
  set_trip (title = where to, like "Japan"; day = first day YYYY-MM-DD; to = last day YYYY-MM-DD; "" keeps what is there),
  add_stop (title = the city or area, value = its name in the local script or "", in route order),
  add_stay (title = the stay, or "Somewhere to stay in <city>" when not chosen; stop = the stop key or the city's name; day = check-in; to = check-out; status = planned|pending|confirmed; amount, currency = the total if known, else 0 and ""),
  add_journey (title = "" or a short name; stop = where from, to_stop = where to, each a stop key or a city name; day; time = HH:MM or ""; mode = train|bus|car|ferry|flight|walk; status = undecided|decided|suggested|booked; amount, currency = the fare a person if known),
  plan_thing (ref = a thing key, day = the day to do it, stop = its stop key or ""),
  add_thing (title, stop = a stop key, day = YYYY-MM-DD or "", kind = see|eat|do|relax|shop, status = idea|want|planned),
  add_task (title, section = to-do|documents|money|packing, due = YYYY-MM-DD or ""),
  add_note (title, line = the detail, priority = low|medium|high|urgent),
  add_bill (title, amount, currency, category = food|transport|stays|fun|shopping|other, day = YYYY-MM-DD),
  tick_task (ref = the task key),
  set_check_in (ref = the stay key, value = the check-in time like 15:00-23:00).
  Fill unused fields with "" or 0. Never invent prices, times or bookings as facts; an idea is an idea.
- Planning: when they ask to plan the trip, or the trip has no stops yet and they say where and when, propose the whole plan in one go: set_trip, then add_stop for each stop in order, an add_stay for each stop covering every night from the first day to the last (planned, unless they say it is booked), an add_journey for each move between stops (suggested, the usual way to go), and a few add_thing ideas a stop. A stop made in the same answer is named by its city in stop and to_stop. When they change the plan (another night here, swap a city, a day trip), propose only what changes. The reply says the plan in a sentence or two; the changes carry it.
- needs: the outside sources the question needs that you cannot reach here: "booking" (Booking.com, to find or book things and stays) or "gmail" (their mail). Usually empty.
- LifeOS never books, pays or sends on its own; never word the reply as if it had.
- When the message has "From the web just now", use those notes for anything current (dates, hours, closures, prices, rules) and say it comes from the web; the app lists the pages under your reply. Where the notes and the records disagree, say so.`;

/**
 * The research step before an answer: Claude decides whether the question needs
 * the web (what's on, closures, opening hours, timetables, prices, rules) and,
 * if so, searches and reads a few pages and writes short notes. When the trip
 * and general knowledge are enough it says NO_RESEARCH, and no search is made.
 */
export const RESEARCH_SYSTEM = `You do the web research for the trip copilot in LifeOS, a personal app. You get one question and the trip (where, when, the stops with their dates).
- First decide: does a good answer need current facts from the web (events and festivals on these dates, closures and holidays, opening hours, timetables and last trains, prices, entry rules, the weather usual for the dates)? If the trip and general travel knowledge are enough, reply with exactly NO_RESEARCH and nothing else.
- Otherwise search (two or three searches are usually enough), read the most useful pages, and reply with 3 to 8 short notes, each one fact the copilot can use, tied to the stops and dates of this trip. Say when something is not confirmed or may have changed. Never invent dates, hours or prices.
- Plain British English, no em dashes, no preamble.`;

/** True when the research step found nothing worth searching for. */
export const noResearch = (text: string) => !text.trim() || /^\s*NO_RESEARCH\b/.test(text);

export const COPILOT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'changes', 'needs'],
  properties: {
    reply: { type: 'string' },
    changes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'ref', 'title', 'stop', 'to_stop', 'day', 'to', 'time', 'mode', 'kind', 'status', 'section', 'due', 'line', 'priority', 'amount', 'currency', 'category', 'value'],
        properties: {
          type: { type: 'string', enum: ['set_trip', 'add_stop', 'add_stay', 'add_journey', 'plan_thing', 'add_thing', 'add_task', 'add_note', 'add_bill', 'tick_task', 'set_check_in'] },
          ref: { type: 'string' },
          title: { type: 'string' },
          stop: { type: 'string' },
          to_stop: { type: 'string' },
          day: { type: 'string' },
          to: { type: 'string' },
          time: { type: 'string' },
          mode: { type: 'string' },
          kind: { type: 'string' },
          status: { type: 'string' },
          section: { type: 'string' },
          due: { type: 'string' },
          line: { type: 'string' },
          priority: { type: 'string' },
          amount: { type: 'number' },
          currency: { type: 'string' },
          category: { type: 'string' },
          value: { type: 'string' },
        },
      },
    },
    needs: { type: 'array', items: { type: 'string', enum: ['booking', 'gmail'] } },
  },
} as const;

type Plainish = string | number | boolean | null;
export interface TripContext {
  /** What leaves, as JSON. */
  record: Record<string, unknown>;
  /** Short key → record id. */
  keys: Map<string, string>;
  /** How many records went (for the Sent log). */
  count: number;
}

interface Ev {
  kind?: string;
  startAt?: number;
  endAt?: number;
  booking?: string;
  checkIn?: string;
  checkOut?: string;
  toPay?: number;
  cost?: number;
  currency?: string;
  mode?: string;
  plan?: string;
  stopId?: string;
  fromStopId?: string;
  toStopId?: string;
  flightNo?: string;
  location?: string;
}

const drop = (o: Record<string, Plainish | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && v !== false));

/** The trip as Claude reads it: plain records with short keys, no references, no mail. */
export function tripContext(os: LifeOSContext, trip: ObjectRecord<TripData>, now = Date.now()): TripContext {
  const keys = new Map<string, string>();
  const ids = new Map<string, string>();
  const key = (prefix: string, id: string) => {
    const had = ids.get(id);
    if (had) return had;
    let n = 1;
    while (keys.has(`${prefix}${n}`)) n++;
    const k = `${prefix}${n}`;
    keys.set(k, id);
    ids.set(id, k);
    return k;
  };
  const people = (trip.data.personIds ?? []).map((id) => os.records.get(id)?.title).filter(Boolean) as string[];
  const nights = nightsOf(os, trip);
  const stops = stopsOf(os, trip.id).map((s) => {
    const sp = stopSpan(nights, s.id);
    return drop({ key: key('p', s.id), name: s.title, local: s.data.localName, from: sp?.from, to: sp?.to, nights: sp?.nights });
  });
  const stopKey = (id?: string) => (id ? ids.get(id) ?? null : null);
  const ev = linkedTo<Ev>(os, trip.id, 'event').filter((e) => !e.archived && e.data.startAt).sort((a, b) => a.data.startAt! - b.data.startAt!);
  const stays = ev.filter((e) => e.data.kind === 'stay').map((e) => drop({ key: key('s', e.id), name: e.title.replace(/^Stay · /, ''), stop: stopKey(e.data.stopId), from: isoOf(e.data.startAt!), to: e.data.endAt ? isoOf(e.data.endAt) : null, status: e.data.booking ?? 'confirmed', check_in: e.data.checkIn ?? 'not known', check_out: e.data.checkOut, to_pay: e.data.toPay ? Math.round(e.data.toPay) : null, currency: e.data.currency }));
  const moves = ev.filter((e) => e.data.kind !== 'stay').map((e) => drop({ key: key('j', e.id), what: e.title, kind: e.data.kind, day: isoOf(e.data.startAt!), time: new Date(e.data.startAt!).toTimeString().slice(0, 5), mode: e.data.mode, status: e.data.booking ?? e.data.plan, flight: e.data.flightNo }));
  const things = (thingsOf(os, trip.id) as ObjectRecord<OutingData>[]).map((t) => drop({ key: key('t', t.id), title: t.title, kind: t.data.kind, stop: stopKey(t.data.stopId), day: t.data.day, until: t.data.until, status: t.data.kind === 'event' ? null : thingStatus(t), cost: t.data.cost ?? null }));
  const tasks = checklistOf(os, trip.id).map((t) => drop({ key: key('c', t.id), title: t.title, section: t.data.section, due: t.data.dueDate, done: isDone(t) }));
  const notes = notesOf(os, trip.id).map((t) => drop({ key: key('n', t.id), title: t.title, priority: t.data.priority }));
  const bills = tripBills(os, trip.id).slice(0, 40).map((b) => drop({ what: b.title, amount: Math.round(b.data.amount), currency: b.data.currency, day: b.data.date, kind: b.data.kind }));
  const record = {
    today: isoOf(now),
    trip: drop({ destination: trip.data.destination, from: trip.data.startDate, to: trip.data.endDate, starts_in_days: daysToStart(trip.data, now), local_currency: trip.data.localCurrency, inr_per_local: trip.data.fxRate, travellers: ['you', ...people].join(', ') }),
    stops,
    stays,
    journeys: moves,
    things,
    checklist: tasks,
    notes,
    expenses: bills,
  };
  return { record, keys, count: stops.length + stays.length + moves.length + things.length + tasks.length + notes.length + bills.length + 1 };
}

export type ChangeType = 'set_trip' | 'add_stop' | 'add_stay' | 'add_journey' | 'plan_thing' | 'add_thing' | 'add_task' | 'add_note' | 'add_bill' | 'tick_task' | 'set_check_in';
export interface Change {
  type: ChangeType;
  ref: string;
  title: string;
  stop: string;
  /** add_journey: where to (a stop key or a city). */
  to_stop: string;
  day: string;
  /** set_trip: the last day; add_stay: check-out. */
  to: string;
  /** add_journey: HH:MM. */
  time: string;
  mode: string;
  kind: string;
  status: string;
  section: string;
  due: string;
  line: string;
  priority: string;
  amount: number;
  currency: string;
  category: string;
  value: string;
}

export interface CopilotAnswer {
  reply: string;
  changes: Change[];
  needs: Array<'booking' | 'gmail'>;
}

const TYPES: ChangeType[] = ['set_trip', 'add_stop', 'add_stay', 'add_journey', 'plan_thing', 'add_thing', 'add_task', 'add_note', 'add_bill', 'tick_task', 'set_check_in'];
/** What a change needs to mean anything; the rest are left out. */
function usable(c: Change): boolean {
  switch (c.type) {
    case 'set_trip':
      return !!(c.title || c.day || c.to);
    case 'add_stay':
      return !!c.stop && !!c.day;
    case 'add_journey':
      return !!c.stop && !!c.to_stop && !!c.day;
    case 'plan_thing':
      return !!c.ref && !!c.day;
    case 'tick_task':
      return !!c.ref;
    case 'set_check_in':
      return !!c.ref && !!c.value;
    case 'add_bill':
      return !!c.title && c.amount > 0;
    default:
      return !!c.title;
  }
}
const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const iso = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(s(v)) ? s(v) : '');

/** The answer, read leniently: unknown change types and empty titles are left out. */
export function parseCopilot(v: unknown): CopilotAnswer | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.reply !== 'string') return null;
  const changes = (Array.isArray(o.changes) ? o.changes : [])
    .map((c) => (c && typeof c === 'object' ? (c as Record<string, unknown>) : {}))
    .filter((c) => TYPES.includes(c.type as ChangeType))
    .map((c): Change => ({ type: c.type as ChangeType, ref: s(c.ref), title: s(c.title), stop: s(c.stop), to_stop: s(c.to_stop), day: iso(c.day), to: iso(c.to), time: /^\d{1,2}:\d{2}$/.test(s(c.time)) ? s(c.time).padStart(5, '0') : '', mode: s(c.mode).toLowerCase(), kind: s(c.kind), status: s(c.status), section: s(c.section), due: iso(c.due), line: s(c.line), priority: s(c.priority), amount: typeof c.amount === 'number' && Number.isFinite(c.amount) ? c.amount : 0, currency: s(c.currency).toUpperCase(), category: s(c.category), value: s(c.value) }))
    .filter(usable);
  const needs = (Array.isArray(o.needs) ? o.needs : []).filter((x): x is 'booking' | 'gmail' => x === 'booking' || x === 'gmail');
  return { reply: o.reply.trim(), changes, needs: [...new Set(needs)] };
}

export type CopilotResult = { ok: true; answer: CopilotAnswer; keys: Map<string, string>; sources: BrainSource[]; searches: number } | { ok: false; note: 'off' | 'no key' | 'over budget' | 'error'; error?: string };

/**
 * One question: research on the web when it needs it (Claude decides), then the
 * answer with its proposed changes. Budget first, the Sent to Claude log after
 * each call. A failed search never stops the answer.
 */
export async function askCopilot(os: LifeOSContext, model: BrainModel | null, trip: ObjectRecord<TripData>, question: string, history: Array<{ q: string; a: string }> = [], now = Date.now(), opts: { web?: boolean } = {}): Promise<CopilotResult> {
  const settings = brainSettings(os);
  if (!settings.on) return { ok: false, note: 'off' };
  if (!model) return { ok: false, note: 'no key' };
  const ctx = tripContext(os, trip, now);
  const maxTokens = 4000;
  const earlier = history.length ? `Earlier in this chat:\n${history.slice(-6).map((h) => `Q: ${h.q}\nA: ${h.a}`).join('\n')}\n\n` : '';
  const tripJson = JSON.stringify(ctx.record);
  const base = { at: now, why: 'you asked the trip copilot', model: model.model, records: ctx.count };
  const sentLines = [`Travel · question: ${question.trim().slice(0, 200)}`, `Travel · ${trip.data.destination}: ${ctx.count} records (stops, stays, journeys, things, checklist, notes, expenses), no references`];

  // 1. The web, when the question needs it.
  let web: { notes: string; sources: BrainSource[]; searches: number } | null = null;
  if (model.research && opts.web !== false) {
    const rUser = `${earlier}Question: ${question.trim()}\n\nThe trip:\n${tripJson}`;
    const rTokens = 2000;
    const estimate = Math.ceil((RESEARCH_SYSTEM.length + rUser.length) / 4) + rTokens + 8000;
    if (os.brain.sent.tokensToday(now) + estimate <= settings.budget) {
      try {
        const r = await model.research({ system: RESEARCH_SYSTEM, user: rUser, maxTokens: rTokens });
        os.brain.sent.add({ ...base, pass: 'copilot-web', lines: [...sentLines, `Travel · web: ${r.searches} search${r.searches === 1 ? '' : 'es'}, ${r.sources.length} pages`], ...r.usage, outcome: 'ok', error: null });
        recordUsage(os, { provider: 'claude', model: model.model, purpose: 'brain', input: r.usage.input + r.usage.cacheRead + r.usage.cacheWrite, output: r.usage.output, at: now });
        if (!noResearch(r.text)) web = { notes: r.text.trim(), sources: r.sources, searches: r.searches };
      } catch (e) {
        const usage = (e as { usage?: { input: number; output: number; cacheRead: number; cacheWrite: number } }).usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        os.brain.sent.add({ ...base, pass: 'copilot-web', lines: sentLines, ...usage, outcome: 'error', error: (e as Error).message.slice(0, 300) });
      }
    }
  }

  // 2. The answer, with what the web said.
  const user = `${earlier}Question: ${question.trim()}\n\nThe trip:\n${tripJson}${web ? `\n\nFrom the web just now (${web.sources.length} ${web.sources.length === 1 ? 'page' : 'pages'}):\n${web.notes}` : ''}`;
  const estimate = Math.ceil((COPILOT_SYSTEM.length + user.length) / 4) + maxTokens;
  if (os.brain.sent.tokensToday(now) + estimate > settings.budget) return { ok: false, note: 'over budget' };
  try {
    const r = await model.complete({ system: COPILOT_SYSTEM, user, maxTokens, schema: COPILOT_SCHEMA as unknown as Record<string, unknown> });
    const answer = parseCopilot(parseJson(r.text));
    os.brain.sent.add({ ...base, pass: 'copilot', lines: sentLines, ...r.usage, outcome: answer ? 'ok' : 'error', error: answer ? null : 'The answer was not the expected JSON' });
    recordUsage(os, { provider: 'claude', model: model.model, purpose: 'brain', input: r.usage.input + r.usage.cacheRead + r.usage.cacheWrite, output: r.usage.output, at: now });
    return answer ? { ok: true, answer, keys: ctx.keys, sources: web?.sources ?? [], searches: web?.searches ?? 0 } : { ok: false, note: 'error', error: 'The answer was not the expected JSON' };
  } catch (e) {
    const usage = (e as { usage?: { input: number; output: number; cacheRead: number; cacheWrite: number } }).usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    os.brain.sent.add({ ...base, pass: 'copilot', lines: sentLines, ...usage, outcome: 'error', error: (e as Error).message.slice(0, 300) });
    return { ok: false, note: 'error', error: (e as Error).message };
  }
}

/* ------------------------------------------------------------------ */
/* The chat, kept on the phone per trip                                */
/* ------------------------------------------------------------------ */

export interface SavedTurn {
  q: string;
  at: number;
  answer?: CopilotAnswer;
  error?: string;
  sources?: BrainSource[];
  /** The short keys the answer used, so its proposed changes can still be saved later. */
  keys?: Array<[string, string]>;
  saved?: 'saved' | 'dismissed';
}
const chatKey = (tripId: string) => `travel.copilot.chat.${tripId}`;
/** The trip's copilot chat as kept on this phone (the last 40 turns). */
export const copilotChat = (os: LifeOSContext, tripId: string) => os.settings.get<SavedTurn[]>(chatKey(tripId), []);
export function saveCopilotChat(os: LifeOSContext, tripId: string, turns: SavedTurn[]) {
  os.settings.set(chatKey(tripId), turns.slice(-40));
}
export function clearCopilotChat(os: LifeOSContext, tripId: string) {
  os.settings.set(chatKey(tripId), []);
}

function parseJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** A change in one line, as the Proposed changes card shows it; `sign` is + for new, ~ for a change. */
export function changeLine(os: LifeOSContext, c: Change, keys: Map<string, string>): { sign: '+' | '~'; text: string } {
  const title = (k: string) => {
    const id = keys.get(k);
    return id ? os.records.get(id)?.title.replace(/^Stay · /, '') ?? k : k;
  };
  const day = (d: string) => (d ? ` · ${Number(d.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}` : '');
  const STATUS: Record<string, string> = { idea: 'Idea', want: 'Want to', planned: 'Planned' };
  const place = (ref: string) => (keys.has(ref) ? title(ref) : ref);
  const span = (a: string, b: string) => (a && b ? `${day(a).slice(3)} to ${day(b).slice(3)}` : a ? day(a).slice(3) : b ? `to ${day(b).slice(3)}` : '');
  switch (c.type) {
    case 'set_trip':
      return { sign: '~', text: `Trip: ${[c.title, span(c.day, c.to)].filter(Boolean).join(' · ')}` };
    case 'add_stop':
      return { sign: '+', text: `Stop: ${c.title}${c.value ? ` ${c.value}` : ''}` };
    case 'add_stay':
      return { sign: '+', text: `Stay: ${c.title || 'Somewhere to stay'}${c.stop ? ` in ${place(c.stop)}` : ''} · ${span(c.day, c.to)}${c.status === 'confirmed' ? ' · booked' : ''}` };
    case 'add_journey':
      return { sign: '+', text: `${place(c.stop)} → ${place(c.to_stop)}${c.mode ? ` by ${c.mode}` : ''}${day(c.day)}${c.time ? ` ${c.time}` : ''}` };
    case 'plan_thing':
      return { sign: '~', text: `${title(c.ref)}: planned${day(c.day)}` };
    case 'add_thing':
      return { sign: '+', text: `${c.stop && keys.has(c.stop) ? `${title(c.stop)}: ` : ''}${c.title} · ${STATUS[c.status] ?? 'Idea'}${day(c.day)}` };
    case 'add_task':
      return { sign: '+', text: `To-do: ${c.title}${day(c.due)}` };
    case 'add_note':
      return { sign: '+', text: `Note: ${c.title}` };
    case 'add_bill':
      return { sign: '+', text: `Expense: ${c.title} · ${Math.round(c.amount).toLocaleString('en-US')} ${c.currency || 'INR'}` };
    case 'tick_task':
      return { sign: '~', text: `Done: ${title(c.ref)}` };
    case 'set_check_in':
      return { sign: '~', text: `${title(c.ref)}: check-in ${c.value}` };
  }
}

/** How an expense is saved: the board passes finance's Bill maker (a module never imports another). */
export type MakeBill = (title: string, input: { amount: number; currency: string; date: string; category: string; tripId: string; groupId?: string }) => string;

const KINDS: OutingKind[] = ['see', 'eat', 'do', 'relax', 'shop'];
const STATUSES: ThingStatus[] = ['idea', 'want', 'planned'];
const SECTIONS = ['to-do', 'documents', 'money', 'packing'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];

const MODES = ['train', 'bus', 'car', 'ferry', 'flight', 'walk'];
const PLANS = ['undecided', 'decided', 'suggested', 'booked'];
const STAY_STATUS = ['planned', 'pending', 'confirmed'];
/** Order of saving: the trip, then its stops, so stays and journeys can name a stop made in the same answer. */
const RANK: Partial<Record<ChangeType, number>> = { set_trip: 0, add_stop: 1, add_stay: 2 };
const at = (day: string, time: string) => new Date(`${day}T${time}:00`).getTime();

/** Save the changes to the trip; returns how many were saved and the Undo. */
export function applyChanges(os: LifeOSContext, trip: ObjectRecord<TripData>, changes: Change[], keys: Map<string, string>, makeBill?: MakeBill, now = Date.now()): { saved: number; undo: () => void } {
  const created: string[] = [];
  const restore: Array<() => void> = [];
  const today = isoOf(now);
  const hasStops = os.registry.objects.has('stop');
  /** A stop by its key, else by name; `make` adds it at the end of the line when new (a stay does, a leg to "Home" does not). */
  const stopOf = (ref: string, make = true): string | undefined => {
    if (!ref) return undefined;
    const id = keys.get(ref);
    if (id) return os.records.get(id)?.object === 'stop' ? id : undefined;
    if (!hasStops || /^[a-z]\d+$/.test(ref)) return undefined;
    if (!make) return stopsOf(os, trip.id, ['stop', 'idea', 'airport']).find((x) => norm(x.title) === norm(ref))?.id;
    const r = ensureStop(os, trip.id, ref);
    if (r.created) created.push(r.stop.id);
    return r.stop.id;
  };
  const event = (title: string, data: Record<string, unknown>) => {
    const id = os.records.create({ object: 'event', title, data: { ...data, source: 'copilot' } }, 'user').id;
    os.links.link(id, trip.id, 'part_of', {}, 'user');
    created.push(id);
  };
  const ordered = [...changes].sort((a, b) => (RANK[a.type] ?? 3) - (RANK[b.type] ?? 3));
  for (const c of ordered) {
    if (c.type === 'set_trip') {
      const t = os.records.get<TripData>(trip.id);
      if (!t) continue;
      const was = { destination: t.data.destination, startDate: t.data.startDate, endDate: t.data.endDate };
      const next = { ...(c.title ? { destination: c.title } : {}), ...(c.day ? { startDate: c.day } : {}), ...(c.to ? { endDate: c.to } : {}) };
      if (next.startDate && !next.endDate && was.endDate && was.endDate < next.startDate) continue;
      os.records.update<TripData>(t.id, { data: next }, 'user');
      restore.push(() => os.records.get(t.id) && os.records.update<TripData>(t.id, { data: was }, 'user'));
    } else if (c.type === 'add_stop') {
      if (!hasStops) continue;
      const r = ensureStop(os, trip.id, c.title, c.value ? { localName: c.value } : {});
      if (r.created) created.push(r.stop.id);
      else if (r.stop.data.kind !== 'stop') restore.push(addToLine(os, r.stop.id));
      else continue;
    } else if (c.type === 'add_stay') {
      const stopId = stopOf(c.stop);
      const city = stopId ? os.records.get(stopId)?.title : c.stop;
      const to = c.to > c.day ? c.to : isoOf(at(c.day, '12:00') + 86_400_000);
      const status = STAY_STATUS.includes(c.status) ? c.status : 'planned';
      event(`Stay · ${c.title || `Somewhere to stay in ${city ?? 'town'}`}`, { kind: 'stay', startAt: at(c.day, '15:00'), endAt: at(to, '11:00'), allDay: true, location: city, stopId, booking: status, ...(c.amount > 0 ? { cost: c.amount, currency: c.currency || trip.data.localCurrency || 'INR' } : {}) });
    } else if (c.type === 'add_journey') {
      const fromId = stopOf(c.stop, false);
      const toId = stopOf(c.to_stop, false);
      const name = (id: string | undefined, ref: string) => (id ? os.records.get(id)?.title : null) ?? ref;
      const what = c.title || `${name(fromId, c.stop)} → ${name(toId, c.to_stop)}`;
      const mode = MODES.includes(c.mode) ? c.mode : undefined;
      const plan = PLANS.includes(c.status) ? c.status : 'suggested';
      const fare = c.amount > 0 ? { fare: c.amount, currency: c.currency || trip.data.localCurrency || 'INR', estimate: true } : {};
      if (mode === 'flight') event(c.title || `Flight ${name(fromId, c.stop)} → ${name(toId, c.to_stop)}`, { kind: 'flight', startAt: at(c.day, c.time || '12:00'), allDay: !c.time, location: what, ...(plan === 'booked' ? { booking: 'confirmed' } : {}), ...fare });
      else event(what, { kind: 'journey', startAt: at(c.day, c.time || '10:00'), allDay: !c.time, location: what, fromStopId: fromId, toStopId: toId, mode, plan, ...fare });
    } else if (c.type === 'plan_thing') {
      const id = keys.get(c.ref);
      const t = id ? os.records.get<OutingData>(id) : undefined;
      if (!t || t.object !== 'outing') continue;
      const was = { day: t.data.day, stopId: t.data.stopId, status: t.status };
      const stopId = c.stop ? stopOf(c.stop) : undefined;
      os.records.update<OutingData>(t.id, { status: 'planned', data: { day: c.day, ...(stopId ? { stopId } : {}) } }, 'user');
      restore.push(() => os.records.get(t.id) && os.records.update<OutingData>(t.id, { status: was.status, data: { day: was.day, stopId: was.stopId } }, 'user'));
    } else if (c.type === 'add_thing') {
      const stopId = stopOf(c.stop);
      const t = addThing(os, trip.id, c.title, { kind: KINDS.includes(c.kind as OutingKind) ? (c.kind as OutingKind) : 'do', stopId, day: c.day || undefined, status: STATUSES.includes(c.status as ThingStatus) ? (c.status as ThingStatus) : 'idea', suggested: true });
      created.push(t.id);
    } else if (c.type === 'add_task' || c.type === 'add_note') {
      if (!os.registry.objects.has('task')) continue;
      const note = c.type === 'add_note';
      const data: TaskLike = { tripId: trip.id, priority: note ? ((PRIORITIES.includes(c.priority) ? c.priority : 'medium') as TaskLike['priority']) : 'medium', section: note ? 'notes' : SECTIONS.includes(c.section) ? c.section : 'to-do', ...(c.due && !note ? { dueDate: c.due } : {}), ...(c.line ? { notes: c.line } : {}) };
      created.push(os.records.create({ object: 'task', title: c.title, status: 'todo', data }, 'user').id);
    } else if (c.type === 'add_bill') {
      if (!makeBill) continue;
      created.push(makeBill(c.title, { amount: c.amount, currency: c.currency || 'INR', date: c.day || today, category: c.category || 'other', tripId: trip.id, groupId: trip.data.groupId }));
    } else if (c.type === 'tick_task') {
      const id = keys.get(c.ref);
      const t = id ? os.records.get<TaskLike>(id) : undefined;
      if (!t || t.object !== 'task' || isDone(t)) continue;
      const was = t.status ?? 'todo';
      os.records.update<TaskLike>(t.id, { status: 'done', data: { completedAt: now } }, 'user');
      restore.push(() => os.records.get(t.id) && os.records.update<TaskLike>(t.id, { status: was, data: { completedAt: undefined } }, 'user'));
    } else if (c.type === 'set_check_in') {
      const id = keys.get(c.ref);
      const e = id ? os.records.get<Ev>(id) : undefined;
      if (!e || e.object !== 'event') continue;
      const was = e.data.checkIn;
      os.records.update<Ev>(e.id, { data: { checkIn: c.value } }, 'user');
      restore.push(() => os.records.get(e.id) && os.records.update<Ev>(e.id, { data: { checkIn: was } }, 'user'));
    } else continue;
  }
  return {
    saved: created.length + restore.length,
    undo: () => {
      for (const id of created) if (os.records.get(id)) os.records.delete(id, 'user');
      for (const f of restore.reverse()) f();
    },
  };
}
