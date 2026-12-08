import type { LifeOSContext } from '@core/registry/context';
import type { ObjectRecord } from '@core/domain/types';
import { trips } from './trips';
import { moneyOf, statusOf, tripOthers, tripStays, tripTickets, type TravelEvent } from './booked';
import { rateFor, tripBills } from './money';
import { markBookingPaid } from './tickets';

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
  eventId: string;
  /** What it pays of the booking, in the booking's currency. */
  pays: number;
}

const what = (e: ObjectRecord<TravelEvent>) => e.title.replace(/^(Stay|Ticket) · /, '');

/** Look at one payment out: ask about the booking it looks like, or leave it. Returns the booking's id. */
export function matchBookingCharge(os: LifeOSContext, txId: string): string | null {
  const tx = os.records.get<Tx>(txId);
  if (!tx || tx.object !== 'transaction' || tx.data.kind !== 'expense' || typeof tx.data.share === 'number') return null;
  if ((tx.data.currency ?? 'INR') !== 'INR' || os.links.forEntity(txId, 'pays').length) return null;
  if (os.filings.forSource(txId).some((f) => f.kind === TRIP_CHARGE)) return null;
  const at = Date.parse(`${tx.data.date}T12:00:00`);
  let best: { e: ObjectRecord<TravelEvent>; tripId: string; pays: number; off: number } | null = null;
  for (const trip of trips(os)) {
    const end = Date.parse(`${trip.data.endDate ?? trip.data.startDate ?? ''}T12:00:00`);
    if (Number.isFinite(end) && at - end > 7 * DAY) continue;
    const billed = new Set(tripBills(os, trip.id).filter((b) => b.data.eventId).map((b) => b.data.eventId!));
    for (const e of [...tripStays(os, trip.id), ...tripTickets(os, trip.id), ...tripOthers(os, trip.id)]) {
      if (statusOf(e) === 'cancelled' || billed.has(e.id)) continue;
      const m = moneyOf(e);
      const rate = rateFor(trip, m.currency);
      if (!rate) continue;
      for (const pays of [m.toPay, m.total ?? 0]) {
        if (!(pays > 0.5)) continue;
        const inr = pays * rate;
        const off = Math.abs(inr - tx.data.amount) / inr;
        if (off <= (m.currency === 'INR' ? 0.01 : 0.06) && (!best || off < best.off)) best = { e, tripId: trip.id, pays, off };
      }
    }
  }
  if (!best) return null;
  const ask: ChargeAsk = { txId, tripId: best.tripId, eventId: best.e.id, pays: best.pays };
  const trip = os.records.get(best.tripId);
  os.filings.add({
    source: 'travel',
    sourceRef: txId,
    kind: TRIP_CHARGE,
    action: 'logged',
    entityId: best.e.id,
    label: `Is ${os.format.currency(tx.data.amount)} ${what(best.e)}, for ${trip?.title ?? 'the trip'}?`,
    flag: `${os.format.currency(tx.data.amount)} out · ${new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`,
    before: ask as unknown as Record<string, unknown>,
  });
  return best.e.id;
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
  const e = a ? os.records.get<TravelEvent>(a.eventId) : null;
  const trip = a ? os.records.get<{ groupId?: string }>(a.tripId) : null;
  if (!f || !a || !tx || !e || !trip || (f.before as { billId?: string }).billId) return null;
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
    os.filings.update(filingId, { before: { ...a, billId, eventBefore: before } });
    os.filings.setChecked(filingId);
    // Another charge asked about for the same booking is answered by this one.
    for (const o of os.filings.ofKind(TRIP_CHARGE, { open: true, limit: 500 })) if (o.id !== filingId && (o.before as { eventId?: string } | null)?.eventId === e.id) os.filings.setChecked(o.id);
  });
  return billId;
}

/** Undo a Yes: the Bill goes (on Splitwise too), the booking is as it was, and the payment is all yours again. */
export function undoBookingCharge(os: LifeOSContext, filingId: string): void {
  const f = os.filings.get(filingId);
  const b = f?.before as unknown as (ChargeAsk & { billId?: string; eventBefore?: { toPay?: number; paidBy?: string } }) | null;
  if (!f || !b?.billId) return;
  os.db.transaction(() => {
    if (os.records.get(b.billId!)) os.records.delete(b.billId!, 'user');
    const e = os.records.get<TravelEvent>(b.eventId);
    if (e && b.eventBefore) os.records.update<TravelEvent>(e.id, { data: { ...e.data, ...b.eventBefore } }, 'user');
    if (os.records.get(b.txId)) os.records.update(b.txId, { data: { share: undefined } }, 'user');
    os.filings.update(filingId, { before: { txId: b.txId, tripId: b.tripId, eventId: b.eventId, pays: b.pays } });
    os.filings.setChecked(filingId, false);
  });
}
