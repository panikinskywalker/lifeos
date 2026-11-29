import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import type { OutingData, TripData } from './types';
import { isoOf } from './trips';
import { statusOf, tripJourneys, tripOthers, type TravelEvent } from './booked';
import { legMode, seatsFromNote } from './planview';
import { thingsOf } from './outings';

/**
 * Tickets & reservations (the trip app's Bookings, 28 Nov): everything that
 * still needs booking, in one list. A train or bus leg with a way to book it
 * or a note on when seats open, a thing to do with a link to book it, and the
 * other bookings (tours, passes). Each says when booking opens, what it costs,
 * what to type into the form, and whether it is booked.
 */
export interface TicketItem {
  src: 'journey' | 'thing' | 'booking';
  id: string;
  kind: 'train' | 'bus' | 'ticket';
  label: string;
  title: string;
  day: string | null;
  time: string | null;
  cost: { amount: number; currency: string; each: boolean; estimate: boolean } | null;
  note: string | null;
  /** When booking opens, if a note says. */
  opensAt: number | null;
  links: Array<{ label: string; url: string }>;
  fill: Array<{ k: string; v: string }> | null;
  fillNote: string | null;
  booked: boolean;
  reference: string | null;
  stopId: string | null;
}

const hhmm = (at: number) => `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`;

export function ticketItems(os: LifeOSContext, trip: ObjectRecord<TripData>): TicketItem[] {
  const out: TicketItem[] = [];
  for (const e of tripJourneys(os, trip.id)) {
    if (statusOf(e) === 'cancelled' || legMode(e) === 'plane' || !(e.data.book?.length || e.data.bookNote)) continue;
    const kind = legMode(e) === 'bus' ? 'bus' : 'train';
    out.push({
      src: 'journey', id: e.id, kind, label: kind === 'bus' ? 'Bus seats' : 'Train seats', title: e.title,
      day: e.data.startAt ? isoOf(e.data.startAt) : null, time: e.data.startAt && !e.data.allDay ? hhmm(e.data.startAt) : null,
      cost: e.data.fare ? { amount: e.data.fare, currency: e.data.currency ?? 'JPY', each: true, estimate: !!e.data.estimate } : null,
      note: e.data.bookNote ?? null, opensAt: e.data.seatsOpenAt ?? seatsFromNote(e.data.bookNote, e.data.startAt) ?? null,
      links: e.data.book ?? [], fill: e.data.fill?.length ? e.data.fill : null, fillNote: e.data.fillNote ?? null,
      booked: e.data.plan === 'booked', reference: e.data.reference ?? null, stopId: e.data.toStopId ?? null,
    });
  }
  for (const t of thingsOf(os, trip.id).filter((x) => x.data.kind !== 'event')) {
    const links = t.data.book ?? [];
    if (!links.length) continue;
    out.push({
      src: 'thing', id: t.id, kind: 'ticket', label: 'Tickets', title: t.title, day: t.data.day ?? null, time: null,
      cost: t.data.cost ? { amount: t.data.cost, currency: trip.data.localCurrency ?? 'JPY', each: true, estimate: true } : null,
      note: t.data.notes ?? null, opensAt: null, links, fill: t.data.fill?.length ? t.data.fill : null, fillNote: t.data.fillNote ?? null,
      booked: !!t.data.booked, reference: null, stopId: t.data.stopId ?? null,
    });
  }
  for (const e of tripOthers(os, trip.id)) {
    if (statusOf(e) === 'cancelled') continue;
    out.push({
      src: 'booking', id: e.id, kind: 'ticket', label: e.data.kind === 'activity' ? 'Booking' : 'Other', title: e.title,
      day: e.data.startAt ? isoOf(e.data.startAt) : null, time: null,
      cost: e.data.cost ? { amount: e.data.cost, currency: e.data.currency ?? 'INR', each: false, estimate: false } : null,
      note: null, opensAt: null, links: e.data.bookingUrl ? [{ label: 'Open booking', url: e.data.bookingUrl }] : [],
      fill: null, fillNote: null, booked: statusOf(e) === 'confirmed', reference: e.data.reference ?? null, stopId: e.data.stopId ?? null,
    });
  }
  return out.sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999') || (a.time ?? '').localeCompare(b.time ?? ''));
}

/** Booked, or back to To book. Gives back an undo. */
export function setTicketBooked(os: LifeOSContext, item: Pick<TicketItem, 'src' | 'id'>, on: boolean): () => void {
  if (item.src === 'journey') {
    const e = os.records.get<TravelEvent>(item.id);
    if (!e) return () => {};
    const was = e.data.plan;
    os.records.update<TravelEvent>(e.id, { data: { ...e.data, plan: on ? 'booked' : was === 'booked' ? 'decided' : was } }, 'user');
    return () => void (os.records.get(e.id) && os.records.update<TravelEvent>(e.id, { data: { ...os.records.get<TravelEvent>(e.id)!.data, plan: was } }, 'user'));
  }
  if (item.src === 'thing') {
    const t = os.records.get<OutingData>(item.id);
    if (!t) return () => {};
    const was = { booked: t.data.booked, status: t.status };
    os.records.update<OutingData>(t.id, { data: { ...t.data, booked: on }, ...(on && t.status !== 'done' ? { status: 'planned' } : {}) }, 'user');
    return () => void (os.records.get(t.id) && os.records.update<OutingData>(t.id, { data: { ...os.records.get<OutingData>(t.id)!.data, booked: was.booked }, status: was.status ?? null }, 'user'));
  }
  return () => {};
}

/**
 * A stay or booking paid (the app's Mark paid): what is still to pay drops by
 * what was paid, and who paid it is noted. Gives back an undo. Adding it to
 * Settle up is the board's (a Bill is Money's).
 */
export function markBookingPaid(os: LifeOSContext, eventId: string, amount: number, payer: string): () => void {
  const e = os.records.get<TravelEvent>(eventId);
  if (!e) return () => {};
  const before = { toPay: e.data.toPay, paidBy: e.data.paidBy };
  const left = Math.max(0, (e.data.toPay ?? e.data.cost ?? 0) - amount);
  os.records.update<TravelEvent>(e.id, { data: { ...e.data, toPay: Math.round(left * 100) / 100, paidBy: payer } }, 'user');
  return () => void (os.records.get(e.id) && os.records.update<TravelEvent>(e.id, { data: { ...os.records.get<TravelEvent>(e.id)!.data, ...before } }, 'user'));
}
