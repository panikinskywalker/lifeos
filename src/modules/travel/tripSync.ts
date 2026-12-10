import type { ObjectRecord } from '@core/domain/types';
import type { SourceDef } from '@core/registry/types';
import type { LifeOSContext } from '@core/registry/context';
import { APP_CATEGORY, APP_LEVEL, APP_SECTION, APP_STATUS, importTripApp, personFor, TRIP_APP_FORMAT, type TripAppSnapshot } from './importApp';

/**
 * The Japan app and LifeOS in step (MODEL.md layer 2, *The Japan app and
 * LifeOS in step*, agreed 10 Dec): both copy their changes through a Notion
 * database, one page per row of the app's database (Key "bookings/<id>",
 * Collection, From app · lifeos, Updated, Removed, Row: the row as base64
 * JSON, since Notion's connector reads text as Markdown). LifeOS keeps a copy
 * of every row (the mirror), files it with the importer, and sends back what
 * changed here: Bills on the trip, checklist ticks and notes resolved, a
 * booking's status and still to pay. Newest edit wins, per row.
 */

export const TRIP_SYNC_SOURCE = 'tripapp';
export const NOTION_TOKEN_KEY = 'notion.token';
/** The one trip kept in step: Japan December 2026, through *Japan trip · LifeOS sync*. */
export const TRIP_SYNC = { dataSource: '43291ce1-3f82-81f6-a4ab-000bc2e9fe76', key: 'japan-dec-2026', destination: 'Japan', look: 'japan' } as const;
const STATE = 'travel.tripsync';

type Row = Record<string, unknown>;
interface Entry {
  row: Row;
  updated: string;
}
export interface TripSyncState {
  /** Notion's last_edited_time read up to. */
  cursor?: string;
  /** Every row, by key. */
  mirror: Record<string, Entry>;
  /** Notion page per key. */
  pages: Record<string, string>;
  /** Each filed record's updatedAt after the last sync: a later one is an edit made here. */
  seen: Record<string, number>;
  /** Keys still to send (a send that failed is tried again). */
  pending: string[];
  /** When the sync began: a delete here before then stays here (29 Nov's duplicate payment). */
  since?: number;
  last?: number;
  error?: string;
}

export const tripSyncState = (os: LifeOSContext): TripSyncState => ({ mirror: {}, pages: {}, seen: {}, pending: [], ...os.settings.get<Partial<TripSyncState>>(STATE, {}) });

/* base64 of UTF-8, by hand: Hermes and Node agree on nothing simpler ------ */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function toB64(text: string): string {
  const b = Array.from(unescape(encodeURIComponent(text)), (c) => c.charCodeAt(0));
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < b.length ? B64[n & 63]! : '=');
  }
  return out;
}
export function fromB64(s: string): string {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  let bin = '';
  for (let i = 0; i < clean.length; i += 4) {
    const n = (B64.indexOf(clean[i]!) << 18) | (B64.indexOf(clean[i + 1] ?? 'A') << 12) | (Math.max(0, B64.indexOf(clean[i + 2] ?? 'A')) << 6) | Math.max(0, B64.indexOf(clean[i + 3] ?? 'A'));
    bin += String.fromCharCode((n >> 16) & 255);
    if (i + 2 < clean.length) bin += String.fromCharCode((n >> 8) & 255);
    if (i + 3 < clean.length) bin += String.fromCharCode(n & 255);
  }
  return decodeURIComponent(escape(bin));
}

/* Notion, the few calls this needs ----------------------------------------- */

interface NotionPage {
  id: string;
  last_edited_time?: string;
  in_trash?: boolean;
  archived?: boolean;
  properties?: Record<string, { title?: Array<{ plain_text?: string }>; rich_text?: Array<{ plain_text?: string }>; select?: { name?: string } | null; checkbox?: boolean }>;
}
type Fetch = typeof fetch;

async function notion<T>(f: Fetch, token: string, method: string, path: string, body?: unknown): Promise<T> {
  const r = await f(`https://api.notion.com/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2025-09-03', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = (await r.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!r.ok) throw new Error(r.status === 404 ? 'Share “Japan trip · LifeOS sync” with the LifeOS integration in Notion' : j?.message ?? `Notion answered ${r.status}`);
  return j as T;
}

const text = (p: NotionPage, k: string) => (p.properties?.[k]?.title ?? p.properties?.[k]?.rich_text ?? []).map((x) => x.plain_text ?? '').join('');
const chunks = (s: string) => (s.match(/[\s\S]{1,2000}/g) ?? ['']).map((content) => ({ type: 'text', text: { content } }));

/** A page's row, or null when it isn't one (a test page, a collection the app doesn't have). */
export function readPage(p: NotionPage): { key: string; col: string; from: string; removed: boolean; updated: string; row: Row | null } | null {
  const key = text(p, 'Key');
  const col = key.split('/')[0]!;
  if (!KINDS[col]) return null;
  const removed = !!p.properties?.Removed?.checkbox || !!p.in_trash || !!p.archived;
  let row: Row | null = null;
  try {
    row = removed ? null : (JSON.parse(fromB64(text(p, 'Row'))) as Row);
  } catch {
    return null;
  }
  return { key, col, from: p.properties?.From?.select?.name ?? 'app', removed, updated: text(p, 'Updated') || p.last_edited_time || '', row };
}

/** A collection → the word in a filed record's source key. */
const KINDS: Record<string, string> = { meta: 'trip', places: 'place', bookings: 'booking', transport: 'leg', days: 'day', things: 'thing', events: 'event', expenses: 'expense', checklist: 'check', alerts: 'alert' };
const tripKey = () => `tripapp:${TRIP_SYNC.key}`;
const sourceKeyOf = (key: string) => {
  const [col, id] = key.split('/') as [string, string];
  return `${tripKey()}:${KINDS[col]}:${id}`;
};
const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([a, b]) => [b, a]));

/** The mirror as a snapshot, for the importer. */
export function snapshotOf(mirror: Record<string, Entry>): TripAppSnapshot {
  const list = (col: string) =>
    Object.entries(mirror)
      .filter(([k]) => k.startsWith(`${col}/`))
      .map(([k, e]) => ({ ...e.row, id: k.slice(col.length + 1) }));
  return { format: TRIP_APP_FORMAT, key: TRIP_SYNC.key, destination: TRIP_SYNC.destination, look: TRIP_SYNC.look, meta: (mirror['meta/trip']?.row ?? {}) as TripAppSnapshot['meta'], places: list('places'), bookings: list('bookings'), transport: list('transport'), days: list('days'), things: list('things'), events: list('events'), expenses: list('expenses'), checklist: list('checklist'), alerts: list('alerts') };
}

/* What changed here, as the app's rows ---------------------------------------- */

const appId = () => Array.from({ length: 20 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

function partyNames(os: LifeOSContext, travellers: string[], me: string) {
  const byId: Record<string, string> = { me };
  for (const t of travellers) if (t !== me) {
    const id = personFor(os, t);
    if (id) byId[id] = t;
  }
  const names = (m: Record<string, number> = {}) => Object.fromEntries(Object.entries(m).filter(([k]) => byId[k]).map(([k, v]) => [byId[k]!, v]));
  const nameOf = (id: string | undefined) => (id ? byId[id] : undefined);
  return { names, nameOf };
}

interface BillData {
  kind?: string;
  amount: number;
  currency?: string;
  inr?: number;
  date: string;
  category?: string;
  split?: { payers?: Record<string, number>; method?: string; shares?: Record<string, number> };
  eventId?: string;
  notes?: string;
  tripId?: string;
  sourceKey?: string;
}

function expenseRow(os: LifeOSContext, b: ObjectRecord<BillData>, names: ReturnType<typeof partyNames>['names']): Row {
  const d = b.data;
  const payers = names(d.split?.payers);
  const shares = names(d.split?.shares);
  const payment = d.kind === 'payment';
  const booking = d.eventId ? /:booking:(.+)$/.exec(os.records.get<{ sourceKey?: string }>(d.eventId)?.data.sourceKey ?? '')?.[1] : undefined;
  return {
    what: b.title,
    amount: d.amount,
    currency: d.currency ?? 'INR',
    inr: d.inr ?? (d.currency && d.currency !== 'INR' ? undefined : d.amount),
    date: d.date,
    category: payment ? 'Settlement' : invert(APP_CATEGORY)[d.category ?? 'other'] ?? 'Other',
    payment,
    payers,
    paidBy: Object.entries(payers).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '',
    split: d.split?.method ?? 'equal',
    shares,
    forWho: Object.keys(shares).filter((k) => shares[k] !== 0),
    booking: booking ?? '',
    notes: d.notes ?? '',
  };
}

interface TaskData {
  dueDate?: string;
  section?: string;
  notes?: string;
  priority?: string;
  personIds?: string[];
  tripId?: string;
  sourceKey?: string;
}

/** Rows to send: what was made, changed or deleted here since the last sync. */
function localChanges(os: LifeOSContext, st: TripSyncState, tripId: string, travellers: string[], me: string): Array<{ key: string; row: Row | null; at: number }> {
  const out: Array<{ key: string; row: Row | null; at: number }> = [];
  const { names, nameOf } = partyNames(os, travellers, me);
  const mine = (sk: string | undefined, kind: string) => !!sk && sk.startsWith(`${tripKey()}:${kind}:`);
  const keyOf = (sk: string, col: string, kind: string) => `${col}/${sk.slice(`${tripKey()}:${kind}:`.length)}`;
  const edited = (r: { id: string; updatedAt: number }) => r.updatedAt > (st.seen[r.id] ?? Infinity);

  for (const b of os.records.query<BillData>('bill', {}, { limit: 5000 })) {
    if (b.data.tripId !== tripId) continue;
    if (!b.data.sourceKey) {
      // Made here (logged, a bank charge said Yes to, a Settle up payment): a new expense in the app, and this Bill is now that row's. One from Splitwise (its own key) stays Splitwise's.
      const key = `expenses/${appId()}`;
      os.records.update(b.id, { data: { sourceKey: sourceKeyOf(key) } }, 'assistant');
      out.push({ key, row: expenseRow(os, os.records.get<BillData>(b.id)!, names), at: Date.now() });
    } else if (mine(b.data.sourceKey, 'expense') && edited(b)) {
      const key = keyOf(b.data.sourceKey!, 'expenses', 'expense');
      out.push({ key, row: { ...st.mirror[key]?.row, ...expenseRow(os, b, names) }, at: b.updatedAt });
    }
  }
  for (const t of os.records.query<TaskData>('task', {}, { limit: 5000 })) {
    if (t.data.tripId !== tripId) continue;
    const sk = t.data.sourceKey;
    const done = t.status === 'done';
    if (mine(sk, 'alert') && edited(t)) {
      const key = keyOf(sk!, 'alerts', 'alert');
      out.push({ key, row: { ...st.mirror[key]?.row, title: t.title, body: t.data.notes ?? '', level: invert(APP_LEVEL)[t.data.priority ?? 'low'] ?? 'info', resolved: done }, at: t.updatedAt });
    } else if ((mine(sk, 'check') && edited(t)) || (!sk && t.data.section !== 'notes')) {
      const key = mine(sk, 'check') ? keyOf(sk!, 'checklist', 'check') : `checklist/${appId()}`;
      if (!sk) os.records.update(t.id, { data: { sourceKey: sourceKeyOf(key) } }, 'assistant');
      const who = (t.data.personIds ?? []).map(nameOf).filter(Boolean);
      out.push({ key, row: { ...st.mirror[key]?.row, text: t.title, done, due: t.data.dueDate ?? '', group: invert(APP_SECTION)[t.data.section ?? 'to-do'] ?? 'To-do', notes: t.data.notes ?? '', who: who.length === 1 ? who[0] : 'Everyone' }, at: t.updatedAt });
    }
  }
  for (const e of os.records.query<{ sourceKey?: string; booking?: string; toPay?: number; cost?: number }>('event', {}, { limit: 5000 })) {
    if (!mine(e.data.sourceKey, 'booking') || !edited(e)) continue;
    const key = keyOf(e.data.sourceKey!, 'bookings', 'booking');
    if (!st.mirror[key]) continue;
    out.push({ key, row: { ...st.mirror[key]!.row, status: invert(APP_STATUS)[e.data.booking ?? 'confirmed'] ?? 'Confirmed', outstanding: e.data.toPay ?? 0, total: e.data.cost ?? st.mirror[key]!.row.total }, at: e.updatedAt });
  }
  // Deleted here since the sync began: removed there too.
  for (const r of os.db.all<{ id: string; sk: string; deleted_at: number }>(`SELECT id, json_extract(data,'$.sourceKey') AS sk, deleted_at FROM records WHERE object IN ('bill','task') AND deleted_at IS NOT NULL AND deleted_at > ? AND json_extract(data,'$.sourceKey') LIKE ?`, [st.since ?? Infinity, `${tripKey()}:%`])) {
    const m = /:(expense|check|alert):(.+)$/.exec(r.sk);
    if (!m) continue;
    const key = `${m[1] === 'expense' ? 'expenses' : m[1] === 'check' ? 'checklist' : 'alerts'}/${m[2]}`;
    if (st.mirror[key]) out.push({ key, row: null, at: r.deleted_at });
  }
  return out;
}

/** A row removed there: the record it made goes here. */
function removeFiled(os: LifeOSContext, key: string) {
  const [col] = key.split('/');
  const object = col === 'expenses' ? 'bill' : col === 'checklist' || col === 'alerts' ? 'task' : col === 'things' || col === 'events' ? 'outing' : col === 'bookings' || col === 'transport' ? 'event' : null;
  if (!object) return;
  const r = os.records.query<{ sourceKey?: string }>(object, { filter: { and: [{ field: 'data.sourceKey', op: 'eq', value: sourceKeyOf(key) }] } }, { limit: 1 })[0];
  if (r) os.records.delete(r.id, 'assistant');
}

/* The sync ------------------------------------------------------------------- */

export interface TripSyncResult {
  pulled: number;
  sent: number;
  imported: boolean;
}

export async function syncTripApp(os: LifeOSContext, opts: { token: string; fetch?: Fetch; me?: string }): Promise<TripSyncResult> {
  const f = opts.fetch ?? fetch;
  const st = tripSyncState(os);
  const ds = TRIP_SYNC.dataSource;
  const out: TripSyncResult = { pulled: 0, sent: 0, imported: false };
  try {
    // 1. What changed there.
    const pages: NotionPage[] = [];
    let next: string | undefined;
    do {
      const r = await notion<{ results: NotionPage[]; has_more?: boolean; next_cursor?: string | null }>(f, opts.token, 'POST', `/data_sources/${ds}/query`, { page_size: 100, ...(next ? { start_cursor: next } : {}), ...(st.cursor ? { filter: { timestamp: 'last_edited_time', last_edited_time: { on_or_after: st.cursor } } } : {}) });
      pages.push(...(r.results ?? []));
      next = r.has_more && r.next_cursor ? r.next_cursor : undefined;
    } while (next);
    const incoming = new Map<string, NonNullable<ReturnType<typeof readPage>>>();
    for (const p of pages) {
      if (p.last_edited_time && (!st.cursor || p.last_edited_time > st.cursor)) st.cursor = p.last_edited_time;
      const x = readPage(p);
      if (!x) continue;
      st.pages[x.key] = p.id;
      const had = st.mirror[x.key];
      if (x.removed ? !had : had && had.updated >= x.updated) continue;
      incoming.set(x.key, x);
    }

    // 2. What changed here (only once the trip is here).
    const trip = os.records.query<{ sourceKey?: string; personIds?: string[] }>('trip', { filter: { and: [{ field: 'data.sourceKey', op: 'eq', value: tripKey() }] } }, { limit: 1 })[0];
    const travellers = ((incoming.get('meta/trip')?.row ?? st.mirror['meta/trip']?.row)?.travellers as string[] | undefined) ?? [];
    const me = opts.me ?? travellers[0] ?? '';
    const local = trip && st.since ? localChanges(os, st, trip.id, travellers, me) : [];
    if (!st.since) st.since = Date.now();

    // 3. Newest edit wins, per row.
    let changed = !trip;
    for (const [key, x] of incoming) {
      const mineToo = local.find((l) => l.key === key);
      if (mineToo && new Date(mineToo.at).toISOString() > x.updated) continue;
      if (mineToo) local.splice(local.indexOf(mineToo), 1);
      if (x.removed) {
        delete st.mirror[key];
        removeFiled(os, key);
      } else st.mirror[key] = { row: x.row!, updated: x.updated };
      changed = true;
      out.pulled++;
    }
    for (const l of local) {
      const updated = new Date().toISOString();
      if (l.row) st.mirror[l.key] = { row: { ...l.row, updatedAt: updated }, updated };
      else delete st.mirror[l.key];
      if (!st.pending.includes(l.key)) st.pending.push(l.key);
      changed = true;
    }

    // 4. File it all, with the importer.
    if (changed && st.mirror['meta/trip']) {
      const r = importTripApp(os, snapshotOf(st.mirror), { me: me || undefined });
      out.imported = true;
      for (const object of ['bill', 'task', 'event'] as const) for (const rec of os.records.query<{ sourceKey?: string; tripId?: string }>(object, {}, { limit: 5000 })) if (rec.data.sourceKey?.startsWith(`${tripKey()}:`) || rec.data.tripId === r.tripId) st.seen[rec.id] = rec.updatedAt;
    }

    // 5. Send what changed here.
    for (const key of [...st.pending]) {
      const e = st.mirror[key];
      const props = { Key: { title: chunks(key) }, Collection: { select: { name: key.split('/')[0] } }, From: { select: { name: 'lifeos' } }, Updated: { rich_text: chunks(e?.updated ?? new Date().toISOString()) }, Removed: { checkbox: !e }, Row: { rich_text: e ? chunks(toB64(JSON.stringify(e.row))) : [] } };
      const page = st.pages[key];
      if (page) await notion(f, opts.token, 'PATCH', `/pages/${page}`, { properties: props });
      else if (e) st.pages[key] = (await notion<{ id: string }>(f, opts.token, 'POST', '/pages', { parent: { data_source_id: ds }, properties: props })).id;
      st.pending = st.pending.filter((k) => k !== key);
      out.sent++;
    }
    st.error = undefined;
    st.last = Date.now();
  } catch (e) {
    st.error = (e as Error).message;
    throw e;
  } finally {
    os.settings.set(STATE, st);
  }
  return out;
}

export const tripAppSource: SourceDef = {
  id: TRIP_SYNC_SOURCE,
  label: 'Trip app (through Notion)',
  modules: ['travel'],
  permission: 'Notion token',
  kind: 'readings',
  available: async (os) => !!(await os.device?.secrets?.get(NOTION_TOKEN_KEY)),
  sync: async (os) => {
    const token = await os.device?.secrets?.get(NOTION_TOKEN_KEY);
    if (!token) return {};
    const r = await syncTripApp(os, { token });
    return { filed: r.pulled + r.sent, cursor: String(Date.now()) };
  },
};
