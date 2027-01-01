import { keepList } from '@core/db/keep';
import { byText } from '@core/format';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import { balancesOf, owedOf, type Balances, type Party, type SplitSpec } from '@core/money/split';
import type { TripData } from './types';
import { isoOf, linkedTo } from './trips';
import { moneyOf, statusOf, tripJourneys, tripOthers, tripStays, tripTickets, type TravelEvent } from './booked';
import { thingsOf, thingStatus } from './outings';
import { nightsOf } from './stops';

/**
 * Money on a trip (the trip template, R7g slice 4; MODEL.md *Money on a trip*):
 * one ledger, as the Japan app keeps it. Paid (the trip's Bills, and what a
 * booking says is paid that no Bill covers), booked (bookings' still to pay)
 * and estimates (what is still ahead: planned bookings, fares, things that
 * cost, the day budgets), each shared among the people it
 * covers, in ₹. Bills are finance's Object, read here as records; the split
 * arithmetic is core's.
 */

export interface BillLike {
  kind: 'spend' | 'payment';
  amount: number;
  currency: string;
  inr?: number;
  rate?: number;
  date: string;
  category?: string;
  split: SplitSpec;
  eventId?: string;
  tripId?: string;
  groupId?: string;
  notes?: string;
  /** The photo, when it came from Split a receipt. */
  receipt?: { uri: string; name?: string; mime?: string };
  /** How the one who paid paid: cash, IC card, card or forex card. */
  paidWith?: 'cash' | 'ic' | 'card' | 'forex';
  /** Which of your IC cards; none means the first. */
  icCard?: string;
  sourceKey?: string;
  instalments?: Array<{ date: string; amount: number }>;
  forBill?: string;
}

/** What the one who paid has paid so far: all of it, unless it is being paid over time. */
export const paidSoFar = (b: Pick<BillLike, 'amount' | 'instalments'>) => (b.instalments ? b.instalments.reduce((n, x) => n + x.amount, 0) : b.amount);

/**
 * A payment toward a spend paid over time (19 Dec). The first says how much
 * was paid already (on the spend's day); the bill counts in full for who owes
 * whom from the start. Returns an undo.
 */
export function addInstalment(os: LifeOSContext, billId: string, amount: number, date: string): () => void {
  const b = os.records.get<BillLike>(billId)!;
  const prev = b.data.instalments;
  const next = prev ? [...prev, { date, amount }] : [{ date: b.data.date, amount }];
  os.records.update<BillLike>(billId, { data: { instalments: next } }, 'user');
  return () => void os.records.update<BillLike>(billId, { data: { instalments: prev } }, 'user');
}

/** Paybacks recorded toward one spend, by who paid them back, in the spend's currency. */
export function paidBackOn(os: LifeOSContext, bill: ObjectRecord<BillLike>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of os.records.query<BillLike>('bill', { filter: { and: [{ field: 'data.forBill', op: 'eq', value: bill.id }] } }, { limit: 500 })) {
    if (p.data.kind !== 'payment') continue;
    const v = p.data.currency === bill.data.currency ? p.data.amount : bill.data.amount ? (billInrOf(p.data) * bill.data.amount) / (billInrOf(bill.data) || 1) : 0;
    for (const who of Object.keys(p.data.split.payers)) out[who] = (out[who] ?? 0) + v;
  }
  return out;
}

/**
 * Your IC card on a trip (Suica, Pasmo; 19 Dec, Rutvij): topped up with cash,
 * which is moving money, never spending, so nothing counts twice; a spend you
 * paid with it comes off its balance. When you type what the card shows, the
 * part your logged spends don't explain is what you forgot to log, offered as
 * one spend. In the trip's local currency; kept in settings, by trip. You can
 * have several (24 Dec), each with its own name, last 4 digits and balance.
 */
export interface IcCardInfo {
  id: string;
  name: string;
  /** As a receipt prints it, which is how a scan knows the card. */
  last4?: string;
}
export interface IcCardLog {
  topUps: Array<{ at: number; date: string; amount: number }>;
  /** The last balance you read off the card, and what the app expected then. */
  checked?: { at: number; balance: number; expected: number; logged?: boolean };
}

export const IC_GAP = 'ic-gap:';
/** The card there was before you could have several: spends and top-ups that name no card are its. */
export const FIRST_IC = 'main';
const icKey = (tripId: string, card: string) => `travel.ic.${tripId}${card === FIRST_IC ? '' : `.${card}`}`;
const icListKey = (tripId: string) => `travel.icCards.${tripId}`;
export const icLog = (os: LifeOSContext, tripId: string, card = FIRST_IC): IcCardLog => os.settings.get<IcCardLog>(icKey(tripId, card), { topUps: [] });
export const icCards = (os: LifeOSContext, tripId: string): IcCardInfo[] => os.settings.get<IcCardInfo[]>(icListKey(tripId), [{ id: FIRST_IC, name: 'IC card' }]);

/** What a card is called where they are listed: its name, else its digits while it has none. */
export const icLabel = (c: Pick<IcCardInfo, 'name' | 'last4'>) => (c.name === 'IC card' && c.last4 ? `IC ··${c.last4}` : c.name);

/** Adds a card, or changes the one with that id. Returns its id and an undo. */
export function saveIcCard(os: LifeOSContext, tripId: string, card: { id?: string; name?: string; last4?: string }, now = Date.now()): { id: string; undo: () => void } {
  const prev = icCards(os, tripId);
  const id = card.id ?? `c${now}`;
  const old = prev.find((c) => c.id === id);
  const next: IcCardInfo = { id, name: card.name || old?.name || 'IC card', last4: card.last4 ?? old?.last4 };
  os.settings.set(icListKey(tripId), old ? prev.map((c) => (c.id === id ? next : c)) : [...prev, next]);
  return { id, undo: () => os.settings.set(icListKey(tripId), prev) };
}

/**
 * Which of your cards a receipt was paid with: the one with its last 4 digits,
 * else the one it leaves with exactly the printed balance, else your only card
 * when nothing says otherwise. 'new' when every card has other digits; null
 * when it can't tell, and you say.
 */
export function icCardFor(os: LifeOSContext, trip: ObjectRecord<TripData>, read: { last4?: string; balance?: number; amount: number }): string | null {
  const cards = icCards(os, trip.id);
  const same = read.last4 ? cards.find((c) => c.last4 === read.last4) : undefined;
  if (same) return same.id;
  const open = read.last4 ? cards.filter((c) => !c.last4) : cards;
  if (!open.length) return 'new';
  const left = read.balance == null ? [] : open.filter((c) => Math.abs(icCard(os, trip, c.id).balance - read.amount - read.balance!) < 0.5);
  if (left.length === 1) return left[0]!.id;
  return cards.length === 1 ? cards[0]!.id : null;
}

/** Whether you used or checked this card on a later day than that, so an older receipt's balance is out of date. */
export function icUsedAfter(os: LifeOSContext, trip: ObjectRecord<TripData>, card: string, day: string): boolean {
  const c = icLog(os, trip.id, card).checked;
  return (!!c && isoOf(c.at) > day) || icSpends(os, trip, card).some((b) => b.data.date > day);
}

/** The card you paid with last, to start Add expense on. */
export function lastIcCard(os: LifeOSContext, trip: ObjectRecord<TripData>): string {
  const cards = icCards(os, trip.id);
  const at = (id: string) => Math.max(0, ...icSpends(os, trip, id).map((b) => b.createdAt));
  return cards.reduce((a, b) => (at(b.id) > at(a.id) ? b : a)).id;
}

const icSpends = (os: LifeOSContext, trip: ObjectRecord<TripData>, card: string) =>
  tripBills(os, trip.id).filter((b) => b.data.kind === 'spend' && b.data.paidWith === 'ic' && (b.data.icCard ?? FIRST_IC) === card && b.data.currency === (trip.data.localCurrency ?? 'JPY') && (b.data.split.payers.me ?? 0) > 0);

export interface IcCard {
  /** What should be on the card now. */
  balance: number;
  toppedUp: number;
  /** What you paid with it, in all. */
  spent: number;
  /** Read off the card and not explained by logged spends: forgot to log, until you log it or leave it. */
  gap: number;
  currency: string;
  used: boolean;
}

export function icCard(os: LifeOSContext, trip: ObjectRecord<TripData>, card = FIRST_IC): IcCard {
  const log = icLog(os, trip.id, card);
  const currency = trip.data.localCurrency ?? 'JPY';
  const mine = icSpends(os, trip, card).map((b) => ({ at: b.createdAt, gap: b.data.sourceKey?.startsWith(IC_GAP) ?? false, amount: b.data.split.payers.me! }));
  const sum = (xs: Array<{ amount: number }>) => xs.reduce((n, x) => n + x.amount, 0);
  const c = log.checked;
  const since = <T extends { at: number }>(xs: T[]) => (c ? xs.filter((x) => x.at > c.at) : xs);
  // After a check, the card starts again from what it showed; a forgotten spend logged from that check is already in it.
  const balance = (c ? c.balance : 0) + sum(since(log.topUps)) - sum(since(mine).filter((x) => !c || !x.gap));
  const gap = c && !c.logged ? Math.max(0, c.expected - c.balance) : 0;
  return { balance, toppedUp: sum(log.topUps), spent: sum(mine), gap, currency, used: log.topUps.length > 0 || mine.length > 0 || !!c };
}

export function topUpIc(os: LifeOSContext, tripId: string, amount: number, now = Date.now(), card = FIRST_IC): () => void {
  const prev = icLog(os, tripId, card);
  os.settings.set(icKey(tripId, card), { ...prev, topUps: [...prev.topUps, { at: now, date: new Date(now).toISOString().slice(0, 10), amount }] });
  return () => os.settings.set(icKey(tripId, card), prev);
}

/** You read the card: what it shows becomes its balance; returns what your logged spends don't explain. */
export function checkIc(os: LifeOSContext, trip: ObjectRecord<TripData>, balance: number, now = Date.now(), card = FIRST_IC): { gap: number; undo: () => void } {
  const prev = icLog(os, trip.id, card);
  const expected = icCard(os, trip, card).balance;
  os.settings.set(icKey(trip.id, card), { ...prev, checked: { at: now, balance, expected } });
  return { gap: Math.max(0, expected - balance), undo: () => os.settings.set(icKey(trip.id, card), prev) };
}

/** The gap is answered: logged as a spend (its Bill made by the caller, keyed IC_GAP) or left as it is. */
export function closeIcGap(os: LifeOSContext, tripId: string, card = FIRST_IC): void {
  const prev = icLog(os, tripId, card);
  if (prev.checked) os.settings.set(icKey(tripId, card), { ...prev, checked: { ...prev.checked, logged: true } });
}

export type Level = 'paid' | 'booked' | 'estimate';
export interface LedgerItem {
  cat: string;
  level: Level;
  inr: number;
  per: Record<Party, number>;
  label: string;
  ref?: string;
  /** A quiet note for the line ("4 nights"). */
  sub?: string;
}

/** You and the people travelling with you. */
export const tripParties = (trip: ObjectRecord<TripData>): Party[] => ['me', ...(trip.data.personIds ?? [])];

/** ₹ for one of a currency on this trip: 1 for ₹, the trip's rate for its local currency, else unknown. */
export const rateFor = (trip: ObjectRecord<TripData>, cur: string | undefined): number | null => (!cur || cur === 'INR' ? 1 : cur === trip.data.localCurrency && trip.data.fxRate ? trip.data.fxRate : (trip.data.rates?.[cur] ?? null));

export const billInrOf = (b: Pick<BillLike, 'amount' | 'currency' | 'inr' | 'rate'>, trip?: ObjectRecord<TripData>) => b.inr ?? (b.currency === 'INR' ? b.amount : b.rate ? b.amount * b.rate : trip ? b.amount * (rateFor(trip, b.currency) ?? 0) : 0);

export function tripBills(os: LifeOSContext, tripId: string): ObjectRecord<BillLike>[] {
  if (!os.registry.objects.has('bill')) return [];
  return keepList(os.db, `bills:${tripId}`, () =>
    os.records
      .query<BillLike>('bill', { filter: { and: [{ field: 'data.tripId', op: 'eq', value: tripId }] } }, { limit: 5000 })
      .filter((b) => !b.archived)
      .sort((a, b) => byText(b.data.date, a.data.date) || byText(a.title, b.title)),
  );
}

const dayMs = (iso: string) => new Date(`${iso}T12:00:00`).getTime();
const addDay = (iso: string, n: number) => isoOf(dayMs(iso) + n * 86_400_000);
/** A stay's nights: check-in day to check-out day, at least one. */
function stayNights(e: ObjectRecord<TravelEvent>): string[] {
  const from = isoOf(e.data.startAt!);
  const to = e.data.endAt ? isoOf(e.data.endAt) : addDay(from, 1);
  const out: string[] = [];
  for (let d = from; d < to; d = addDay(d, 1)) out.push(d);
  return out.length ? out : [from];
}
const nightsWord = (e: ObjectRecord<TravelEvent>) => {
  const n = stayNights(e).length;
  return `${n} ${n === 1 ? 'night' : 'nights'}`;
};

const CAT: Record<string, string> = { stay: 'stays', ticket: 'flights', activity: 'other', other: 'other' };
const even = (inr: number, who: Party[]) => Object.fromEntries(who.map((p) => [p, inr / who.length]));

/** Who a booking covers: a ticket its person (you when none), anything else you and the others named. */
function covers(e: ObjectRecord<TravelEvent>, parties: Party[]): Party[] {
  const people = (e.data.personIds ?? []).filter((p) => parties.includes(p));
  if (e.data.kind === 'ticket') return people.length ? people : ['me'];
  return ['me', ...people];
}

/** A person's budget for one day, in the local currency: that day's own, else the daily allowance. */
export const dayBudgetOf = (trip: ObjectRecord<TripData>, day: string): number => trip.data.dayBudgets?.[day] ?? trip.data.dailyAllowance ?? 0;

/** Each person's part of what was spent on a day out: that day's spends but stays, flights and bookings, which are paid once for the trip. */
export function everydaySpent(os: LifeOSContext, trip: ObjectRecord<TripData>, day: string, skip?: Set<string>): Record<Party, number> {
  const out: Record<Party, number> = {};
  for (const b of tripBills(os, trip.id)) {
    if (b.data.kind !== 'spend' || !b.data.amount || b.data.date !== day || skip?.has(b.id) || ['stays', 'flights'].includes(b.data.category ?? '')) continue;
    if (b.data.eventId && os.records.get<TravelEvent>(b.data.eventId)?.data.kind !== 'journey') continue;
    const f = billInrOf(b.data, trip) / b.data.amount;
    for (const [p, v] of Object.entries(owedOf(b.data.amount, b.data.split))) out[p] = (out[p] ?? 0) + v * f;
  }
  return out;
}

/**
 * The journeys' fares not logged yet, and for whom. A fare is logged by a spend
 * tied to the journey, or by a transport spend of the same money (within 3%,
 * as a booking's is); each spend answers one journey, the earliest first.
 */
function faresAhead(os: LifeOSContext, trip: ObjectRecord<TripData>, bills: ObjectRecord<BillLike>[], parties: Party[]) {
  const used = new Set<string>();
  const spends = bills.filter((b) => b.data.kind === 'spend' && b.data.amount);
  // Once per spend: every journey looks through all of them.
  const forWho = new Map(spends.map((b) => [b.id, Object.entries(owedOf(b.data.amount, b.data.split)).filter(([, v]) => v > 0.005).map(([p]) => p)]));
  const open = tripJourneys(os, trip.id)
    .filter((j) => j.data.startAt)
    .sort((a, b) => a.data.startAt! - b.data.startAt!)
    .flatMap((j) => {
      const rate = rateFor(trip, j.data.currency ?? trip.data.localCurrency);
      if (!j.data.fare || rate == null) return [];
      const each = j.data.fare * rate;
      let who = parties;
      for (const b of spends) {
        if (used.has(b.id) || !who.length) continue;
        const on = forWho.get(b.id)!;
        const same = !b.data.eventId && b.data.category === 'transport' && on.every((p) => who.includes(p)) && Math.abs(billInrOf(b.data, trip) - each * on.length) < each * on.length * 0.03;
        if (b.data.eventId !== j.id && !same) continue;
        used.add(b.id);
        who = who.filter((p) => !on.includes(p));
      }
      return who.length ? [{ j, each, who, day: isoOf(j.data.startAt!) }] : [];
    });
  return { open, used };
}

export function tripLedger(os: LifeOSContext, trip: ObjectRecord<TripData>, now = Date.now()): LedgerItem[] {
  const parties = tripParties(trip);
  const n = parties.length;
  const items: LedgerItem[] = [];
  const bills = tripBills(os, trip.id);
  const billed = new Set(bills.filter((b) => b.data.kind === 'spend' && b.data.eventId).map((b) => b.data.eventId!));
  const push = (cat: string, level: Level, inr: number, per: Record<Party, number>, label: string, ref?: string, sub?: string) => {
    if (inr > 0.005) items.push({ cat, level, inr, per, label, ref, ...(sub ? { sub } : {}) });
  };
  for (const e of [...tripStays(os, trip.id), ...tripTickets(os, trip.id), ...tripOthers(os, trip.id)]) {
    const s = statusOf(e);
    if (s === 'cancelled') continue;
    const m = moneyOf(e);
    const rate = rateFor(trip, m.currency);
    if (m.total == null || rate == null) continue;
    const who = covers(e, parties);
    const cat = CAT[e.data.kind ?? 'other'] ?? 'other';
    const label = e.title.replace(/^(Stay|Ticket) · /, '');
    const sub = e.data.kind === 'stay' ? nightsWord(e) : undefined;
    if (s === 'planned') {
      if (e.data.startAt && isoOf(e.data.startAt) < isoOf(now)) continue;
      push('planned', 'estimate', m.total * rate, even(m.total * rate, who), label, e.id, sub);
      continue;
    }
    if (!billed.has(e.id)) push(cat, 'paid', m.paid * rate, even(m.paid * rate, who), label, e.id, sub);
    push(cat, 'booked', m.toPay * rate, even(m.toPay * rate, who), label, e.id, sub);
  }
  for (const b of bills) {
    if (b.data.kind !== 'spend' || !b.data.amount) continue;
    const inr = billInrOf(b.data, trip);
    const f = inr / b.data.amount;
    const per = Object.fromEntries(Object.entries(owedOf(b.data.amount, b.data.split)).map(([p, v]) => [p, v * f]));
    push(b.data.category ?? 'other', 'paid', inr, per, b.title, b.id);
  }
  // Estimates are only what is still ahead (23 Dec, Rutvij): a day that is done is what was spent on it, a fare with
  // its spend logged is that spend, and what you spend today comes off what today was expected to cost.
  const { startDate, endDate } = trip.data;
  const today = isoOf(now);
  const started = !!startDate && today >= startDate;
  const lr = rateFor(trip, trip.data.localCurrency);
  const fares = faresAhead(os, trip, bills, parties);
  const spentToday = started ? everydaySpent(os, trip, today, fares.used) : {};
  const ahead = (cat: string, each: number, who: Party[], day: string | undefined, label: string, ref?: string) => {
    if (day && day < today) return;
    const per: Record<Party, number> = {};
    for (const p of who) {
      const off = day === today ? Math.min(each, spentToday[p] ?? 0) : 0;
      if (off) spentToday[p]! -= off;
      per[p] = each - off;
    }
    push(cat, 'estimate', Object.values(per).reduce((x, y) => x + y, 0), per, label, ref);
  };
  for (const f of fares.open) ahead('transport', f.each, f.who, f.day, f.j.title, f.j.id);
  for (const t of thingsOf(os, trip.id)) {
    const st = thingStatus(t);
    // A thing you only want to do counts while you plan; once you are away it counts when it has a day.
    if (!t.data.cost || lr == null || !(st === 'planned' || (st === 'want' && (!started || t.data.day)))) continue;
    if (!t.data.day && endDate && today > endDate) continue;
    ahead('things', t.data.cost * lr, parties, t.data.day, t.title, t.id);
  }
  if (lr != null && startDate && endDate) {
    const days: number[] = [];
    for (let d = started ? today : startDate; d < endDate; d = addDay(d, 1)) {
      const each = dayBudgetOf(trip, d);
      if (each && started && d === today) ahead('daily', each * lr, parties, d, 'Today, what is left of the day budget');
      else if (each) days.push(each);
    }
    const each = days.reduce((x, y) => x + y, 0) * lr;
    const word = days.length === 1 ? 'day' : 'days';
    if (days.length) push('daily', 'estimate', each * n, even(each * n, parties), new Set(days).size === 1 ? `${days.length} ${word} × ${days[0]!.toLocaleString('en-US')} a person` : `${days.length} ${word} at their own budgets`);
  }
  return items;
}

export interface Projected {
  paid: number;
  booked: number;
  estimate: number;
  total: number;
}

/** The three levels, for one person (their part) or everyone (the whole). */
export function projectedOf(items: LedgerItem[], party?: Party): Projected {
  const p: Projected = { paid: 0, booked: 0, estimate: 0, total: 0 };
  for (const it of items) {
    const v = party ? it.per[party] ?? 0 : it.inr;
    p[it.level] += v;
    p.total += v;
  }
  return p;
}

export const CATEGORY_LABEL: Record<string, string> = { flights: 'Flights', stays: 'Stays', transport: 'Trains & buses', things: 'Things to do', daily: 'Daily spending', planned: 'Planned bookings', food: 'Food', fun: 'Fun', shopping: 'Shopping', other: 'Other' };

/** Where the money goes, biggest first, for one person or everyone. */
export function byCategory(items: LedgerItem[], party?: Party): Array<{ cat: string; inr: number; items: LedgerItem[] }> {
  const m = new Map<string, { cat: string; inr: number; items: LedgerItem[] }>();
  for (const it of items) {
    const v = party ? it.per[party] ?? 0 : it.inr;
    if (v <= 0.005) continue;
    const row = m.get(it.cat) ?? { cat: it.cat, inr: 0, items: [] };
    row.inr += v;
    row.items.push(it);
    m.set(it.cat, row);
  }
  return [...m.values()].sort((a, b) => b.inr - a.inr);
}

/** Everyone's balances from the trip's Bills, with the Group's Simplify debts. */
export function tripBalances(os: LifeOSContext, trip: ObjectRecord<TripData>): Balances {
  const simplify = trip.data.groupId ? !!os.records.get<{ simplifyDebts?: boolean }>(trip.data.groupId)?.data.simplifyDebts : false;
  return balancesOf(
    tripBills(os, trip.id).map((b) => ({ amount: b.data.amount, inr: billInrOf(b.data, trip), spec: b.data.split, payment: b.data.kind === 'payment' })),
    { simplify, parties: tripParties(trip) },
  );
}

/** What each person has paid back so far, in ₹: in who owes whom, never in Paid. */
export function paidBackBy(os: LifeOSContext, trip: ObjectRecord<TripData>): Record<Party, number> {
  const out: Record<Party, number> = {};
  for (const b of tripBills(os, trip.id)) {
    if (b.data.kind !== 'payment' || !b.data.amount) continue;
    for (const [p, v] of Object.entries(b.data.split.payers)) out[p] = (out[p] ?? 0) + (v * billInrOf(b.data, trip)) / b.data.amount;
  }
  return out;
}

/** Bookings with a paid part no Bill covers yet: offered to add to Settle up, or to tie to the spend already there for about the same money (`same`). */
export function notInSettleUp(os: LifeOSContext, trip: ObjectRecord<TripData>): Array<{ e: ObjectRecord<TravelEvent>; amount: number; currency: string; same?: { id: string; title: string } }> {
  const bills = tripBills(os, trip.id);
  const billed = new Set(bills.filter((b) => b.data.eventId).map((b) => b.data.eventId!));
  const loose = bills.filter((b) => b.data.kind === 'spend' && !b.data.eventId);
  const sameAs = (x: { e: ObjectRecord<TravelEvent>; amount: number; currency: string }) => {
    const inr = x.amount * (rateFor(trip, x.currency) ?? 0);
    const b = loose.find((l) => l.data.category === CAT[x.e.data.kind ?? 'other'] && inr > 0 && Math.abs(billInrOf(l.data, trip) - inr) / inr < 0.03);
    return b ? { ...x, same: { id: b.id, title: b.title } } : x;
  };
  return [...tripStays(os, trip.id), ...tripTickets(os, trip.id), ...tripOthers(os, trip.id)]
    .filter((e) => statusOf(e) !== 'cancelled' && statusOf(e) !== 'planned' && !billed.has(e.id))
    .map((e) => ({ e, amount: moneyOf(e).paid, currency: moneyOf(e).currency }))
    .filter((x) => x.amount > 0.5)
    .map(sameAs);
}

/** The journeys table: date, journey, takes, cost each. */
export function journeysTable(os: LifeOSContext, trip: ObjectRecord<TripData>) {
  return tripJourneys(os, trip.id).map((j) => ({ id: j.id, day: isoOf(j.data.startAt!), title: j.title, mode: j.data.mode ?? null, takes: j.data.takes ?? null, fare: j.data.fare ?? null, currency: j.data.currency ?? trip.data.localCurrency ?? 'INR', estimate: !!j.data.estimate }));
}


/* ------------------------------------------------------------------ */
/* The Budget page's reading of the ledger (JP-Money)                   */
/* ------------------------------------------------------------------ */

/** A ledger line as the Budget page lists it: one per booking or spend, with how much of it is paid. */
export interface CategoryLine {
  ref?: string;
  label: string;
  sub?: string;
  inr: number;
  word: 'Paid' | 'Part paid' | 'To pay' | 'Estimate';
}

/** A category's lines, one per booking or spend (its paid and still-to-pay parts together), biggest first. */
export function categoryLines(items: LedgerItem[], party?: Party): CategoryLine[] {
  const m = new Map<string, { line: CategoryLine; paid: number; booked: number; estimate: number }>();
  items.forEach((it, i) => {
    const v = party ? it.per[party] ?? 0 : it.inr;
    if (v <= 0.005) return;
    const key = it.ref ? `${it.ref}` : `#${i}`;
    const row = m.get(key) ?? { line: { ref: it.ref, label: it.label, sub: it.sub, inr: 0, word: 'Paid' as const }, paid: 0, booked: 0, estimate: 0 };
    row.line.inr += v;
    row[it.level] += v;
    m.set(key, row);
  });
  return [...m.values()]
    .map(({ line, paid, booked, estimate }) => ({ ...line, word: estimate > 0.005 && !paid && !booked ? ('Estimate' as const) : booked > 0.005 ? (paid > 0.005 ? ('Part paid' as const) : ('To pay' as const)) : ('Paid' as const) }))
    .sort((a, b) => b.inr - a.inr);
}

/** One day of the trip, in ₹: what is projected (the allowance, the night's stay, the fares, things planned) and what was spent (Bills dated that day). */
export interface DayCost {
  day: string;
  projected: number;
  allowance: number;
  stay: number;
  fares: number;
  things: number;
  spent: number;
  /** What `spent` was on, by spend category (food, transport, stays...). */
  cats: Record<string, number>;
  /** Where you sleep that night (none on the last day). */
  stopId: string | null;
  /** A journey that day, and where it goes. */
  moving: boolean;
  toStopId: string | null;
}

/** Each day from Starts to Ends, for one person (their part) or everyone (the whole). */
/**
 * The days a spend counts on, each with its part: the day it was logged, or for
 * a stay's spend (tied to it), each of its nights (19 Dec, Rutvij: "the
 * projected cost day by day includes cost of stay but the spent so far does
 * not"), as the projected cost spreads it.
 */
function spendDays(os: LifeOSContext, b: ObjectRecord<BillLike>): Array<[string, number]> {
  const e = b.data.eventId ? os.records.get<TravelEvent>(b.data.eventId) : null;
  if (!e || e.data.kind !== 'stay' || !e.data.startAt) return [[b.data.date, 1]];
  const ns = stayNights(e);
  return ns.map((d) => [d, 1 / ns.length]);
}

export function costByDay(os: LifeOSContext, trip: ObjectRecord<TripData>, party?: Party): DayCost[] {
  const { startDate, endDate } = trip.data;
  if (!startDate || !endDate || endDate < startDate) return [];
  const parties = tripParties(trip);
  const n = parties.length;
  const lr = rateFor(trip, trip.data.localCurrency);
  const nights = nightsOf(os, trip);
  const days = new Map<string, DayCost>();
  for (let d = startDate; d <= endDate; d = addDay(d, 1)) {
    const night = nights.find((x) => x.day === d);
    days.set(d, { day: d, projected: 0, allowance: 0, stay: 0, fares: 0, things: 0, spent: 0, cats: {}, stopId: night?.stopId ?? null, moving: false, toStopId: null });
  }
  const perHead = (inr: number, who: Party[]) => (party ? (who.includes(party) ? inr / who.length : 0) : inr);
  if (lr != null && (!party || parties.includes(party))) {
    for (const d of days.values()) d.allowance = dayBudgetOf(trip, d.day) * lr * (party ? 1 : n);
  }
  for (const e of tripStays(os, trip.id)) {
    if (statusOf(e) === 'cancelled') continue;
    const m = moneyOf(e);
    const rate = rateFor(trip, m.currency);
    if (m.total == null || rate == null) continue;
    const ns = stayNights(e);
    const each = perHead((m.total * rate) / ns.length, covers(e, parties));
    for (const d of ns) {
      const x = days.get(d);
      if (x) x.stay += each;
    }
  }
  for (const j of tripJourneys(os, trip.id)) {
    const x = days.get(isoOf(j.data.startAt!));
    if (!x) continue;
    x.moving = true;
    x.toStopId = j.data.toStopId ?? x.toStopId;
    const rate = rateFor(trip, j.data.currency ?? trip.data.localCurrency);
    if (j.data.fare && rate != null) x.fares += j.data.fare * rate * (party ? (parties.includes(party) ? 1 : 0) : n);
  }
  if (lr != null) {
    for (const t of thingsOf(os, trip.id)) {
      const x = t.data.day ? days.get(t.data.day) : undefined;
      if (!x || !t.data.cost || !['planned', 'done'].includes(thingStatus(t))) continue;
      x.things += t.data.cost * lr * (party ? (parties.includes(party) ? 1 : 0) : n);
    }
  }
  for (const b of tripBills(os, trip.id)) {
    if (b.data.kind !== 'spend' || !b.data.amount) continue;
    const inr = billInrOf(b.data, trip);
    const v = party ? (owedOf(b.data.amount, b.data.split)[party] ?? 0) * (inr / b.data.amount) : inr;
    for (const [d, f] of spendDays(os, b)) {
      const x = days.get(d);
      if (!x) continue;
      const c = b.data.category ?? 'other';
      x.spent += v * f;
      x.cats[c] = (x.cats[c] ?? 0) + v * f;
    }
  }
  return [...days.values()].map((d) => ({ ...d, projected: d.allowance + d.stay + d.fares + d.things }));
}

/** What a day costs as it stands: once done, what was spent on it; today, that or what was expected if more; ahead, what is expected. */
export const dayStands = (d: DayCost, today: string): number => (d.day < today ? d.spent : d.day === today ? Math.max(d.spent, d.projected) : d.projected);

/**
 * Today's money (23 Dec, Rutvij), for one person or everyone: the day's budget
 * you set and what is left of it, and what a day may cost from here for the
 * trip to stay under the Budget: the cap, less what was spent before today and
 * what bookings still need, over the days left with today in. No estimates in
 * it. Before the trip it is the first day; once the trip is over, null.
 */
export interface DayMoney {
  day: string;
  started: boolean;
  spent: number;
  budget: number | null;
  daysLeft: number;
  ceiling: { cap: number; perDay: number; before: number; toPay: number; /** Fares and things still ahead: they come out of the days too. */ plans: number } | null;
}

export function dayMoney(os: LifeOSContext, trip: ObjectRecord<TripData>, party?: Party, now = Date.now()): DayMoney | null {
  const { startDate, endDate } = trip.data;
  const today = isoOf(now);
  if (!startDate || !endDate || endDate < startDate || today > endDate) return null;
  const started = today >= startDate;
  const day = started ? today : startDate;
  const heads = party ? 1 : tripParties(trip).length;
  const on = started ? everydaySpent(os, trip, day) : {};
  const spent = party ? on[party] ?? 0 : Object.values(on).reduce((a, v) => a + v, 0);
  const lr = rateFor(trip, trip.data.localCurrency);
  const budget = dayBudgetOf(trip, day);
  const daysLeft = Math.round((dayMs(endDate) - dayMs(day)) / 86_400_000) + 1;
  const items = tripLedger(os, trip, now);
  const p = projectedOf(items, party);
  const before = p.paid - spent;
  const toPay = p.booked + projectedOf(items.filter((i) => i.cat === 'planned'), party).total;
  const plans = projectedOf(items.filter((i) => i.level === 'estimate' && i.cat !== 'daily' && i.cat !== 'planned'), party).total;
  const cap = (trip.data.budget ?? 0) * heads;
  return { day, started, spent, budget: budget && lr != null ? budget * lr * heads : null, daysLeft, ceiling: cap ? { cap, perDay: (cap - before - toPay) / daysLeft, before, toPay, plans } : null };
}

/**
 * Every spend on the trip to look through (23 Dec, Rutvij): the Bills, and what
 * bookings say is paid or still to pay that no Bill has. Paybacks are nobody's
 * spend. `share` is each person's part of `inr`, `paid` who paid it, `toPay`
 * what the shop or hotel is still owed.
 */
export interface SpendRow {
  id: string;
  booking: boolean;
  title: string;
  date: string;
  cat: string;
  inr: number;
  toPay: number;
  share: Record<Party, number>;
  owe: Record<Party, number>;
  paid: Record<Party, number>;
  /** The days it counts on (a stay's nights), each with its part. */
  days: Array<[string, number]>;
  receipt: boolean;
}

export function spendRows(os: LifeOSContext, trip: ObjectRecord<TripData>, now = Date.now()): SpendRow[] {
  const times = (m: Record<Party, number>, f: number) => Object.fromEntries(Object.entries(m).filter(([, v]) => v > 0.005).map(([p, v]) => [p, v * f]));
  const rows: SpendRow[] = tripBills(os, trip.id)
    .filter((b) => b.data.kind === 'spend' && b.data.amount)
    .map((b) => {
      const inr = billInrOf(b.data, trip);
      const f = inr / b.data.amount;
      const open = Math.max(0, b.data.amount - paidSoFar(b.data)) / b.data.amount;
      const share = times(owedOf(b.data.amount, b.data.split), f);
      return { id: b.id, booking: false, title: b.title, date: b.data.date, cat: b.data.category ?? 'other', inr, toPay: inr * open, share, owe: times(share, open), paid: times(b.data.split.payers, f), days: spendDays(os, b), receipt: !!b.data.receipt };
    });
  const bookings = new Map<string, SpendRow>();
  const events = new Map(linkedTo<TravelEvent>(os, trip.id, 'event').map((e) => [e.id, e]));
  for (const it of tripLedger(os, trip, now)) {
    const e = it.level !== 'estimate' && it.ref ? events.get(it.ref) : null;
    if (!e) continue;
    const nights = e.data.kind === 'stay' && e.data.startAt ? stayNights(e) : null;
    const date = e.data.startAt ? isoOf(e.data.startAt) : trip.data.startDate ?? isoOf(now);
    const row = bookings.get(e.id) ?? { id: e.id, booking: true, title: it.label, date, cat: it.cat, inr: 0, toPay: 0, share: {}, owe: {}, paid: {}, days: nights ? nights.map((d) => [d, 1 / nights.length] as [string, number]) : [[date, 1] as [string, number]], receipt: false };
    if (it.level === 'paid') Object.assign(row, { inr: it.inr, share: it.per, paid: e.data.paidBy ? { [e.data.paidBy]: it.inr } : {} });
    else Object.assign(row, { toPay: it.inr, owe: it.per });
    bookings.set(e.id, row);
  }
  return [...rows, ...bookings.values()];
}

/** What to look at: a day, a category, a person, and for them what they paid or their share. */
export interface SpendPick {
  day?: string | null;
  cat?: string | null;
  who?: Party | null;
  by?: 'paid' | 'share';
}

/**
 * The spends that fit, with the amount asked about (the whole, what the person
 * paid, or their share), and the sums beside them: each person's share and paid
 * over the same day and category, and each category over the same day and person.
 */
export function lookThrough(rows: SpendRow[], pick: SpendPick) {
  const { day, cat, who, by = 'share' } = pick;
  const at = (r: SpendRow) => (day ? r.days.find(([d]) => d === day)?.[1] ?? 0 : 1);
  const all = rows.map((r) => {
    const f = at(r);
    const paid = who ? r.paid[who] ?? 0 : 0;
    const inr = who ? (by === 'paid' ? paid : r.share[who] ?? 0) : r.inr;
    const toPay = who ? (by === 'paid' ? (r.inr ? (r.toPay * paid) / r.inr : 0) : r.owe[who] ?? 0) : r.toPay;
    return { row: r, f, inr: inr * f, toPay: toPay * f };
  });
  const fits = (x: (typeof all)[number]) => x.inr > 0.005 || x.toPay > 0.005;
  const list = all.filter((x) => fits(x) && (!cat || x.row.cat === cat));
  const people: Record<Party, { share: number; paid: number }> = {};
  for (const { row, f } of all) {
    if (cat && row.cat !== cat) continue;
    for (const [p, v] of Object.entries(row.share)) (people[p] ??= { share: 0, paid: 0 }).share += v * f;
    for (const [p, v] of Object.entries(row.paid)) (people[p] ??= { share: 0, paid: 0 }).paid += v * f;
  }
  const cats: Record<string, number> = {};
  for (const x of all) if (fits(x)) cats[x.row.cat] = (cats[x.row.cat] ?? 0) + x.inr;
  return { list, total: list.reduce((n, x) => n + x.inr, 0), toPay: list.reduce((n, x) => n + x.toPay, 0), people, cats };
}

/** One day's spends in ₹, as a record of who paid what: the group's total, each person's paid and part, and every spend that day (paybacks left out). */
export interface DaySpend {
  total: number;
  people: Array<{ party: Party; paid: number; part: number }>;
  bills: Array<{ bill: ObjectRecord<BillLike>; inr: number; payer: Party }>;
}

export function daySpend(os: LifeOSContext, trip: ObjectRecord<TripData>, day: string): DaySpend {
  const parties = tripParties(trip);
  const paid: Record<string, number> = {};
  const part: Record<string, number> = {};
  const bills: DaySpend['bills'] = [];
  for (const b of tripBills(os, trip.id)) {
    if (b.data.kind !== 'spend' || !b.data.amount) continue;
    const share = spendDays(os, b).find(([d]) => d === day)?.[1];
    if (!share) continue;
    const inr = billInrOf(b.data, trip) * share;
    const f = inr / b.data.amount;
    for (const [p, v] of Object.entries(b.data.split.payers)) paid[p] = (paid[p] ?? 0) + v * f;
    for (const [p, v] of Object.entries(owedOf(b.data.amount, b.data.split))) part[p] = (part[p] ?? 0) + v * f;
    bills.push({ bill: b, inr, payer: Object.keys(b.data.split.payers)[0] ?? 'me' });
  }
  const who = [...parties, ...Object.keys({ ...paid, ...part }).filter((p) => !parties.includes(p))];
  return { total: bills.reduce((s, x) => s + x.inr, 0), people: who.map((p) => ({ party: p, paid: paid[p] ?? 0, part: part[p] ?? 0 })).filter((x) => x.paid > 0.005 || x.part > 0.005), bills };
}

/** A 7-day ordinary Japan Rail Pass, in yen (the price since October 2023). */
export const JR_PASS_7 = 50000;

/** What the Budget page's insight cards say, worked out from the ledger; each only when the data supports it. */
export type Insight =
  | { kind: 'priciest'; day: string; inr: number; fares: number; stay: number; stopId: string | null; toStopId: string | null }
  | { kind: 'railpass'; pass: number; fares: number; payOff: boolean; buses: number }
  | { kind: 'stops'; dearStopId: string; dearAvg: number; cheapStopId: string | null; cheapNight: number }
  | { kind: 'spare'; left: number; days: number; perDay: number };

export function moneyInsights(os: LifeOSContext, trip: ObjectRecord<TripData>, days: DayCost[], items: LedgerItem[], party?: Party, now = Date.now()): Insight[] {
  const out: Insight[] = [];
  // A day that is done is what was spent on it, so its plan's fares and night don't explain it.
  const today = isoOf(now);
  days = days.map((d) => ({ ...d, projected: dayStands(d, today), ...(d.day < today ? { fares: 0, stay: d.cats.stays ?? 0 } : {}) }));
  const priced = days.filter((d) => d.projected > 0.5);
  if (priced.length >= 2) {
    const top = priced.reduce((a, b) => (b.projected > a.projected ? b : a));
    out.push({ kind: 'priciest', day: top.day, inr: top.projected, fares: top.fares, stay: top.stay, stopId: top.stopId, toStopId: top.toStopId });
  }
  if (trip.data.localCurrency === 'JPY') {
    const js = tripJourneys(os, trip.id).filter((j) => j.data.fare && (j.data.currency ?? 'JPY') === 'JPY');
    if (js.length >= 2) {
      const fares = js.reduce((a, j) => a + j.data.fare!, 0);
      out.push({ kind: 'railpass', pass: JR_PASS_7, fares, payOff: fares > JR_PASS_7, buses: js.filter((j) => /bus/i.test(j.data.mode ?? '')).length });
    }
  }
  const byStop = new Map<string, { total: number; stay: number; n: number }>();
  for (const d of days) {
    if (!d.stopId) continue;
    const s = byStop.get(d.stopId) ?? { total: 0, stay: 0, n: 0 };
    s.total += d.projected;
    s.stay += d.stay;
    s.n++;
    byStop.set(d.stopId, s);
  }
  if (byStop.size >= 2) {
    const all = [...byStop.entries()].map(([id, s]) => ({ id, avg: s.total / s.n, night: s.stay / s.n }));
    const dear = all.reduce((a, b) => (b.avg > a.avg ? b : a));
    const stays = all.filter((x) => x.night > 0.5 && x.id !== dear.id);
    const cheap = stays.length ? stays.reduce((a, b) => (b.night < a.night ? b : a)) : null;
    if (dear.avg > 0.5) out.push({ kind: 'stops', dearStopId: dear.id, dearAvg: dear.avg, cheapStopId: cheap?.id ?? null, cheapNight: cheap?.night ?? 0 });
  }
  const cap = trip.data.budget ? trip.data.budget * (party ? 1 : tripParties(trip).length) : 0;
  if (cap) {
    const left = cap - projectedOf(items, party).total;
    const ahead = days.filter((d) => d.day >= today).length;
    if (left > 0.5 && ahead) out.push({ kind: 'spare', left, days: ahead, perDay: left / ahead });
  }
  return out;
}

/** Things that cost, a person, in the local currency: the planned ones and the ones you want to (with how many have no price yet). */
export function thingsCost(os: LifeOSContext, tripId: string): { planned: { count: number; names: string[]; cost: number; ids: string[] }; want: { count: number; names: string[]; cost: number; unknown: number; ids: string[] } } {
  const out = { planned: { count: 0, names: [] as string[], cost: 0, ids: [] as string[] }, want: { count: 0, names: [] as string[], cost: 0, unknown: 0, ids: [] as string[] } };
  for (const t of thingsOf(os, tripId).sort((a, b) => (a.data.day ?? '9').localeCompare(b.data.day ?? '9') || a.title.localeCompare(b.title))) {
    if (t.data.kind === 'event' || t.data.cost === 0) continue;
    const s = thingStatus(t);
    const g = s === 'planned' || s === 'done' ? out.planned : s === 'want' ? out.want : null;
    if (!g) continue;
    if (g === out.planned && t.data.cost == null) continue;
    g.count++;
    g.names.push(t.title);
    g.ids.push(t.id);
    if (t.data.cost != null) g.cost += t.data.cost;
    else out.want.unknown++;
  }
  return out;
}

/** Mark a cancelled booking's refund as back (or not back after all); returns its Undo. */
export function markRefunded(os: LifeOSContext, eventId: string, on = true, now = Date.now()): () => void {
  const e = os.records.get<TravelEvent>(eventId);
  if (!e) throw new Error(`Booking ${eventId} not found`);
  const was = e.data.refundedAt;
  os.records.update<TravelEvent>(eventId, { data: { refundedAt: on ? now : undefined } }, 'user');
  return () => {
    if (os.records.get(eventId)) os.records.update<TravelEvent>(eventId, { data: { refundedAt: was } }, 'user');
  };
}

/** Cancelled bookings with money paid on them: the refund still to come, and each person's part. */
export function pendingRefunds(os: LifeOSContext, trip: ObjectRecord<TripData>): Array<{ e: ObjectRecord<TravelEvent>; inr: number; each: number }> {
  const parties = tripParties(trip);
  return [...tripStays(os, trip.id), ...tripTickets(os, trip.id), ...tripOthers(os, trip.id)]
    .filter((e) => statusOf(e) === 'cancelled' && !e.data.refundedAt)
    .map((e) => {
      const m = moneyOf(e);
      const inr = m.paid * (rateFor(trip, m.currency) ?? 0);
      return { e, inr, each: inr / covers(e, parties).length };
    })
    .filter((x) => x.inr > 0.5);
}

/**
 * The trip's spends and paybacks as a spreadsheet (CSV; 20 Dec, Splitwise's
 * export): one line each, oldest first, with who paid and each person's share
 * in the spend's own currency, and its ₹ value.
 */
export function tripCsv(os: LifeOSContext, trip: ObjectRecord<TripData>, name: (p: string) => string): string {
  const parties = ['me', ...(trip.data.personIds ?? [])];
  const cell = (v: string | number) => (typeof v === 'number' ? String(Math.round(v * 100) / 100) : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = ['Date', 'What', 'Category', 'Kind', 'Amount', 'Currency', '₹ value', 'Paid by', ...parties.map((p) => `${name(p)}'s share`), 'Notes'];
  const rows = tripBills(os, trip.id)
    .slice()
    .sort((a, b) => a.data.date.localeCompare(b.data.date) || a.createdAt - b.createdAt)
    .map((b) => {
      const owed = owedOf(b.data.amount, b.data.split);
      const paid = Object.entries(b.data.split.payers).filter(([, v]) => v > 0).map(([p, v]) => `${name(p)} ${Math.round(v * 100) / 100}`).join('; ');
      const pay = b.data.kind === 'payment';
      return [b.data.date, b.title, pay ? '' : b.data.category ?? 'other', pay ? 'Payback' : 'Spend', b.data.amount, b.data.currency, billInrOf(b.data, trip), paid, ...parties.map((p) => (pay ? '' : owed[p] ?? 0)), (b.data.notes ?? '').replace(/\n/g, ' / ')];
    });
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\n');
}

/**
 * The trip's spends in ₹ (Splitwise's totals, 20 Dec): the group's total by
 * category, and each person's share (by category) and what they paid.
 * Paybacks are left out.
 */
export function spendTotals(os: LifeOSContext, trip: ObjectRecord<TripData>): { total: number; byCat: Record<string, number>; people: Record<Party, { share: number; paid: number; byCat: Record<string, number> }> } {
  const out = { total: 0, byCat: {} as Record<string, number>, people: {} as Record<Party, { share: number; paid: number; byCat: Record<string, number> }> };
  for (const p of tripParties(trip)) out.people[p] = { share: 0, paid: 0, byCat: {} };
  for (const b of tripBills(os, trip.id)) {
    if (b.data.kind !== 'spend' || !b.data.amount) continue;
    const inr = billInrOf(b.data, trip);
    const f = inr / b.data.amount;
    const c = b.data.category ?? 'other';
    out.total += inr;
    out.byCat[c] = (out.byCat[c] ?? 0) + inr;
    for (const [p, v] of Object.entries(owedOf(b.data.amount, b.data.split))) {
      const x = (out.people[p] ??= { share: 0, paid: 0, byCat: {} });
      x.share += v * f;
      x.byCat[c] = (x.byCat[c] ?? 0) + v * f;
    }
    for (const [p, v] of Object.entries(b.data.split.payers)) (out.people[p] ??= { share: 0, paid: 0, byCat: {} }).paid += v * f;
  }
  return out;
}
