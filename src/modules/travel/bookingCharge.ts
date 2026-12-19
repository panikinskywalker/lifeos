import type { LifeOSContext } from '@core/registry/context';
import type { ObjectRecord } from '@core/domain/types';
import { trips } from './trips';
import { moneyOf, statusOf, tripOthers, tripStays, tripTickets, type TravelEvent } from './booked';
import { rateFor, tripBills } from './money';
import { markBookingPaid } from './tickets';
import { owedOf, type SplitSpec } from '@core/money/split';

/**
 * A bank charge that is a trip booking (8 Dec, Rutvij: "I was charged 35k, the
 * app should see it is like the cost of my hotel, ask me, and if I say yes
 * update everything"): a payment out close to what a booking still has to pay,
 * or costs, in rupees (within 1%, or 6% for one in another currency, for the
 * card's exchange), on a trip not long over, is asked about in To check. Yes
 * marks the booking paid by you and puts it in Settle up as a Bill, split
 * equally between everyone it covers, for what the bank took; the payment's
 * share becomes yours, so only your part counts as your spending. The Bill
 * reaches Udhari and Splitwise like any other. Travel never imports finance:
 * the Transaction and the Bill are read and written through core.
 */

export const TRIP_CHARGE = 'trip-booking-charge';
const DAY = 86_400_000;

interface Tx {
  amount: number;
  kind: string;
  date: string;
  currency?: string;
  share?: number;
}

export interface ChargeAsk {
  txId: string;
  tripId: string;
  /** The booking; empty for a spend in Settle up you paid (19 Dec), which is then `billId`. */
  eventId?: string;
  /** What it pays of the booking, in the booking's currency. */
  pays: number;
  /** Already in Settle up (from the trip app, or added by hand): the payment is that Bill's, made by you. */
  billId?: string | null;
}

const what = (e: ObjectRecord<TravelEvent>) => e.title.replace(/^(Stay|Ticket) · /, '');

/** Look at one payment out: ask about the booking or trip spend it looks like, or leave it. Returns its id. */
export function matchBookingCharge(os: LifeOSContext, txId: string): string | null {
  const tx = os.records.get<Tx>(txId);
  if (!tx || tx.object !== 'transaction' || tx.data.kind !== 'expense' || typeof tx.data.share === 'number') return null;
  if ((tx.data.currency ?? 'INR') !== 'INR' || os.links.forEntity(txId, 'pays').length) return null;
  if (os.filings.forSource(txId).some((f) => f.kind === TRIP_CHARGE)) return null;
  const at = Date.parse(`${tx.data.date}T12:00:00`);
  let best: { title: string; eventId?: string; tripId: string; pays: number; off: number; billId?: string } | null = null;
  for (const trip of trips(os)) {
    const end = Date.parse(`${trip.data.endDate ?? trip.data.startDate ?? ''}T12:00:00`);
    if (Number.isFinite(end) && at - end > 7 * DAY) continue;
    const billOf = new Map(tripBills(os, trip.id).filter((b) => b.data.eventId && b.data.kind === 'spend').map((b) => [b.data.eventId!, b]));
    for (const e of [...tripStays(os, trip.id), ...tripTickets(os, trip.id), ...tripOthers(os, trip.id)]) {
      if (statusOf(e) === 'cancelled') continue;
      const m = moneyOf(e);
      const rate = rateFor(trip, m.currency);
      if (!rate) continue;
      // Paid in full and in Settle up already: the charge may be what paid that Bill, if no payment is tied to it yet.
      // Still something to pay (a deposit in Settle up, the rest not): the charge is the rest, a Bill of its own.
      const bill = billOf.get(e.id);
      const settled = !!bill && m.toPay <= 0.5;
      if (settled && os.links.forEntity(bill!.id, 'pays').some((l) => l.other.object === 'transaction')) continue;
      const values = settled ? [(bill!.data.inr ?? bill!.data.amount) / rate] : bill ? [m.toPay] : [m.toPay, m.total ?? 0];
      for (const pays of values) {
        if (!(pays > 0.5)) continue;
        const inr = pays * rate;
        const off = Math.abs(inr - tx.data.amount) / inr;
        if (off <= (m.currency === 'INR' ? 0.01 : 0.06) && (!best || off < best.off)) best = { title: what(e), eventId: e.id, tripId: trip.id, pays, off, billId: settled ? bill!.id : undefined };
      }
    }
    // A spend you paid on your own, within a day of the charge (19 Dec, Rutvij: "my own spends should also reflect in my money board"): the charge may be what paid it.
    for (const b of tripBills(os, trip.id)) {
      // A booking's spend too (Nara Stay, 19 Dec): what you paid for it may be this charge though the booking still shows some to pay.
      if (b.data.kind !== 'spend' || Object.keys(b.data.split.payers).join() !== 'me' || !b.data.amount) continue;
      if (Math.abs(Date.parse(`${b.data.date}T12:00:00`) - at) > 1.5 * DAY) continue;
      if (os.links.forEntity(b.id, 'pays').some((l) => l.other.object === 'transaction')) continue;
      const inr = b.data.inr ?? b.data.amount;
      const off = Math.abs(inr - tx.data.amount) / inr;
      if (off <= (b.data.currency === 'INR' ? 0.01 : 0.06) && (!best || off < best.off)) best = { title: b.title, tripId: trip.id, pays: b.data.amount, off, billId: b.id };
    }
  }
  if (!best) return null;
  const ask: ChargeAsk = { txId, tripId: best.tripId, eventId: best.eventId, pays: best.pays, billId: best.billId ?? null };
  const trip = os.records.get(best.tripId);
  os.filings.add({
    source: 'travel',
    sourceRef: txId,
    kind: TRIP_CHARGE,
    action: 'logged',
    entityId: best.eventId ?? best.billId,
    label: `Is ${os.format.currency(tx.data.amount)} ${best.title}, for ${trip?.title ?? 'the trip'}?`,
    flag: `${os.format.currency(tx.data.amount)} out · ${new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`,
    before: ask as unknown as Record<string, unknown>,
  });
  return best.eventId ?? best.billId ?? null;
}

/** Every recent payment out not yet looked at (once on start). */
export function matchBookingCharges(os: LifeOSContext, days = 30): number {
  if (!os.registry.objects.has('transaction') || !os.registry.objects.has('bill')) return 0;
  const since = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  let n = 0;
  for (const t of os.records.query<Tx>('transaction', { filter: { and: [{ field: 'data.kind', op: 'eq', value: 'expense' }, { field: 'data.date', op: 'gte', value: since }] } }, { limit: 5000 })) {
    if (matchBookingCharge(os, t.id)) n++;
  }
  return n;
}

/**
 * Yes: the booking is paid by you; a Bill for what the bank took goes into
 * Settle up, split equally between everyone it covers (to Udhari and
 * Splitwise); the payment is that booking's, and only your part is your spend.
 */
export function confirmBookingCharge(os: LifeOSContext, filingId: string): string | null {
  const f = os.filings.get(filingId);
  const a = f?.before as unknown as ChargeAsk | null;
  const tx = a ? os.records.get<Tx>(a.txId) : null;
  const e = a?.eventId ? os.records.get<TravelEvent>(a.eventId) : null;
  const trip = a ? os.records.get<{ groupId?: string }>(a.tripId) : null;
  if (!f || !a || !tx || !trip || (f.before as { done?: boolean }).done) return null;
  if (a.billId) return confirmExisting(os, filingId, a, tx);
  if (!e) return null;
  const who = e.data.kind === 'ticket' && (e.data.personIds ?? []).length ? e.data.personIds! : ['me', ...(e.data.personIds ?? [])];
  const amount = tx.data.amount;
  const each = Math.round((amount / who.length) * 100) / 100;
  let billId = '';
  os.db.transaction(() => {
    const before = { toPay: e.data.toPay, paidBy: e.data.paidBy };
    markBookingPaid(os, e.id, a.pays, 'me');
    billId = os.records.create({ object: 'bill', title: what(e), data: { kind: 'spend', amount, currency: 'INR', inr: amount, date: tx.data.date, category: e.data.kind === 'stay' ? 'stays' : e.data.kind === 'ticket' ? 'flights' : 'other', split: { payers: { me: amount }, method: 'equal', shares: Object.fromEntries(who.map((p: string) => [p, 1])) }, tripId: a.tripId, groupId: trip.data.groupId, eventId: e.id } }, 'user').id;
    os.links.link(a.txId, billId, 'pays', {}, 'user');
    os.records.update(a.txId, { data: { share: who.includes('me') ? each : 0 } }, 'user');
    os.filings.update(filingId, { before: { ...a, billId, made: true, done: true, eventBefore: before } });
    os.filings.setChecked(filingId);
    // Another charge asked about for the same booking is answered by this one.
    for (const o of os.filings.ofKind(TRIP_CHARGE, { open: true, limit: 500 })) if (o.id !== filingId && (o.before as { eventId?: string } | null)?.eventId === e.id) os.filings.setChecked(o.id);
  });
  return billId;
}

/** The payment is this Bill's, paid by you; only your part is your spending. Returns who was down as paying before. */
function tie(os: LifeOSContext, txId: string, billId: string): Record<string, number> | null {
  const bill = os.records.get<{ amount: number; inr?: number; split: SplitSpec }>(billId);
  if (!bill) return null;
  const split = bill.data.split;
  const rate = bill.data.amount ? (bill.data.inr ?? bill.data.amount) / bill.data.amount : 1;
  const mine = Math.round((owedOf(bill.data.amount, split).me ?? 0) * rate * 100) / 100;
  // Paid by you: someone else down as having paid it (a guess from the trip app) is changed, and Splitwise gets the change.
  if (Object.keys(split.payers).join() !== 'me') os.records.update(bill.id, { data: { split: { ...split, payers: { me: bill.data.amount } } } }, 'user');
  os.links.link(txId, bill.id, 'pays', {}, 'user');
  os.records.update(txId, { data: { share: mine } }, 'user');
  return split.payers;
}

/** Yes, for a booking already in Settle up: the payment is that Bill's, paid by you; only your part is your spending. */
function confirmExisting(os: LifeOSContext, filingId: string, a: ChargeAsk, tx: ObjectRecord<Tx>): string | null {
  const billId = a.billId!;
  let ok = false;
  os.db.transaction(() => {
    const before = tie(os, tx.id, billId);
    if (!before) return;
    ok = true;
    os.filings.update(filingId, { before: { ...a, done: true, payersBefore: before } });
    os.filings.setChecked(filingId);
    for (const o of os.filings.ofKind(TRIP_CHARGE, { open: true, limit: 500 })) {
      const ob = o.before as { eventId?: string; billId?: string | null } | null;
      if (o.id !== filingId && (a.eventId ? ob?.eventId === a.eventId : ob?.billId === billId)) os.filings.setChecked(o.id);
    }
  });
  return ok ? billId : null;
}

/**
 * Card payments that could be what paid a spend (19 Dec, Rutvij: tie one by
 * hand when To check did not ask): out within 3 days of it, in ₹ within 15%,
 * not already counted at a share; nearest amount first.
 */
export function chargesFor(os: LifeOSContext, billId: string): Array<ObjectRecord<Tx & { merchant?: string }>> {
  const b = os.records.get<{ amount: number; inr?: number; date: string }>(billId);
  if (!b || !os.registry.objects.has('transaction')) return [];
  const inr = b.data.inr ?? b.data.amount;
  const at = Date.parse(`${b.data.date}T12:00:00`);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return os.records
    .query<Tx & { merchant?: string }>('transaction', { filter: { and: [{ field: 'data.kind', op: 'eq', value: 'expense' }, { field: 'data.date', op: 'gte', value: day(at - 3 * DAY) }, { field: 'data.date', op: 'lte', value: day(at + 3 * DAY) }] } }, { limit: 500 })
    .filter((t) => typeof t.data.share !== 'number' && Math.abs(t.data.amount - inr) / inr <= 0.15 && !os.links.forEntity(t.id, 'pays').length)
    .sort((x, y) => Math.abs(x.data.amount - inr) - Math.abs(y.data.amount - inr));
}

/** You tie a payment to a spend you paid, as Yes in To check does; a question about either is answered. Returns Undo. */
export function tieCharge(os: LifeOSContext, txId: string, billId: string): (() => void) | null {
  let before: Record<string, number> | null = null;
  const closed: string[] = [];
  os.db.transaction(() => {
    before = tie(os, txId, billId);
    if (!before) return;
    for (const o of os.filings.ofKind(TRIP_CHARGE, { open: true, limit: 500 })) {
      const ob = o.before as { txId?: string; billId?: string | null } | null;
      if (ob?.txId === txId || ob?.billId === billId) {
        os.filings.setChecked(o.id);
        closed.push(o.id);
      }
    }
  });
  if (!before) return null;
  const payers = before;
  return () =>
    os.db.transaction(() => {
      os.links.unlink(txId, billId, 'pays', 'user');
      const bill = os.records.get<{ split: SplitSpec }>(billId);
      if (bill) os.records.update(bill.id, { data: { split: { ...bill.data.split, payers } } }, 'user');
      if (os.records.get(txId)) os.records.update(txId, { data: { share: undefined } }, 'user');
      for (const id of closed) os.filings.setChecked(id, false);
    });
}

/** Undo a Yes: a Bill it made goes (on Splitwise too), or the one it was tied to is as it was; the booking is as it was, and the payment is all yours again. */
export function undoBookingCharge(os: LifeOSContext, filingId: string): void {
  const f = os.filings.get(filingId);
  const b = f?.before as unknown as (ChargeAsk & { done?: boolean; made?: boolean; eventBefore?: { toPay?: number; paidBy?: string }; payersBefore?: Record<string, number> }) | null;
  if (!f || !b?.done || !b.billId) return;
  os.db.transaction(() => {
    if (b.made) {
      if (os.records.get(b.billId!)) os.records.delete(b.billId!, 'user');
    } else {
      os.links.unlink(b.txId, b.billId!, 'pays', 'user');
      const bill = os.records.get<{ split: SplitSpec }>(b.billId!);
      if (bill && b.payersBefore) os.records.update(bill.id, { data: { split: { ...bill.data.split, payers: b.payersBefore } } }, 'user');
    }
    const e = b.eventId ? os.records.get<TravelEvent>(b.eventId) : null;
    if (e && b.eventBefore) os.records.update<TravelEvent>(e.id, { data: { ...e.data, ...b.eventBefore } }, 'user');
    if (os.records.get(b.txId)) os.records.update(b.txId, { data: { share: undefined } }, 'user');
    os.filings.update(filingId, { before: { txId: b.txId, tripId: b.tripId, eventId: b.eventId, pays: b.pays, billId: b.made ? null : b.billId } });
    os.filings.setChecked(filingId, false);
  });
}
