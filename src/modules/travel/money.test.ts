import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { balancesOf, owedOf, splitLeft, splitProblem, type LedgerEntry } from '@core/money/split';
import { crmModule } from '../crm';
import { financeModule, makeBill, makePayment, billBalanceWith } from '../finance';
import { balanceWith, settleUp, undoSettle } from '../finance/split';
import { spendInRange } from '../finance/lib';
import { projectsModule } from '../projects';
import { placesModule } from '../places';
import { FIRST_IC, icCardFor, icCards, icUsedAfter, lastIcCard, saveIcCard, byCategory, categoryLines, checklistOf, costByDay, daySpend, tripParties, JR_PASS_7, moneyInsights, markRefunded, pendingRefunds, thingsCost, emergencyFor, filterChecklist, importTripApp, rateFor, TRIP_CHARGE, confirmBookingCharge, undoBookingCharge, chargesFor, tieCharge, tripCsv, spendTotals, addInstalment, paidBackOn, paidSoFar, icCard, topUpIc, checkIc, closeIcGap, IC_GAP, notesOf, notInSettleUp, projectedOf, readyToFly, sectionsOf, travelModule, tripBalances, tripLedger, TRIP_APP_FORMAT, type TripAppSnapshot, type TripData } from '.';

/**
 * The trip template, slices 4 and 5: money shared Splitwise's way (core's
 * arithmetic, finance's Bill, the trip's ledger) and prep (the checklist,
 * notes, ready to fly, emergency numbers). The snapshot is made up in the
 * Japan app's shape.
 */

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule, projectsModule, placesModule, travelModule], registry: new Registry() });
});
afterEach(() => os.db.close());

describe('splitting, as Splitwise does', () => {
  it('five ways to split; the shares always add up', () => {
    expect(owedOf(100, { method: 'equal', shares: { a: 1, b: 1, c: 1 } })).toEqual({ a: 33.33, b: 33.33, c: 33.34 });
    expect(owedOf(100, { method: 'exact', shares: { a: 70, b: 30 } })).toEqual({ a: 70, b: 30 });
    expect(owedOf(200, { method: 'percent', shares: { a: 25, b: 75 } })).toEqual({ a: 50, b: 150 });
    expect(owedOf(90, { method: 'shares', shares: { a: 2, b: 1 } })).toEqual({ a: 60, b: 30 });
    expect(owedOf(90, { method: 'adjust', shares: { a: 15, b: 0, c: 0 } })).toEqual({ a: 40, b: 25, c: 25 });
    expect(splitProblem(100, { payers: { a: 90 }, method: 'equal', shares: { a: 1 } })).toBe('What each person paid must add up to the amount.');
    expect(splitProblem(100, { payers: { a: 100 }, method: 'percent', shares: { a: 50, b: 40 } })).toBe('The percentages must add up to 100%.');
  });

  it('balances pair by pair or simplified; a payback evens them and is nobody’s spend', () => {
    const entries: LedgerEntry[] = [
      { amount: 300, inr: 300, spec: { payers: { a: 300 }, method: 'equal' as const, shares: { a: 1, b: 1, c: 1 } } },
      { amount: 90, inr: 90, spec: { payers: { b: 90 }, method: 'equal' as const, shares: { b: 1, c: 1 } } },
    ];
    const pairs = balancesOf(entries);
    expect(pairs.net).toEqual({ a: 200, b: -55, c: -145 });
    expect(pairs.debts).toEqual([{ from: 'b', to: 'a', amount: 100 }, { from: 'c', to: 'a', amount: 100 }, { from: 'c', to: 'b', amount: 45 }]);
    expect(balancesOf(entries, { simplify: true }).debts).toEqual([{ from: 'c', to: 'a', amount: 145 }, { from: 'b', to: 'a', amount: 55 }]);
    const paid = balancesOf([...entries, { amount: 145, inr: 145, spec: { payers: { c: 145 }, method: 'exact' as const, shares: { a: 145 } }, payment: true }], { simplify: true });
    expect(paid.debts).toEqual([{ from: 'b', to: 'a', amount: 55 }]);
    expect(paid.share.c).toBe(145);
  });
});

describe('Bill, and People’s balances', () => {
  it('a Bill you paid for someone is what they owe you; settling makes a payback Bill; Undo removes it', () => {
    const priya = os.records.create({ object: 'person', title: 'Priya', data: {} }).id;
    makeBill(os, 'Priya’s visa', { amount: 4000, date: '2026-11-16', split: { payers: { me: 4000 }, method: 'equal', shares: { [priya]: 1 } } });
    makeBill(os, 'Dinner', { amount: 2000, currency: 'JPY', rate: 0.6, date: '2026-12-26', split: { payers: { [priya]: 2000 }, method: 'equal', shares: { me: 1, [priya]: 1 } } });
    expect(billBalanceWith(os, priya)).toBe(3400);
    expect(balanceWith(os, priya)).toBe(3400);
    const s = settleUp(os, priya);
    expect(balanceWith(os, priya)).toBe(0);
    expect(os.records.get(s.billId!)!.title).toBe('Priya paid You');
    undoSettle(os, s);
    expect(balanceWith(os, priya)).toBe(3400);
    makePayment(os, priya, 'me', 400, { date: '2026-12-27' });
    expect(balanceWith(os, priya)).toBe(3000);
  });
});

const snap: TripAppSnapshot = {
  format: TRIP_APP_FORMAT,
  key: 'sample',
  destination: 'Japan',
  meta: { travellers: ['Asha', 'Ben', 'Cy'], start: '2026-12-18', end: '2026-12-20', fx: { JPY: 0.6 }, budgetPP: 100000, dailyPP: 5000 },
  places: [{ id: 'tokyo', name: 'Tokyo', kind: 'stop', order: 1 }],
  bookings: [
    { id: 's1', kind: 'stay', status: 'Confirmed', title: 'Inn', placeId: 'tokyo', start: '2026-12-18', end: '2026-12-20', total: 30000, outstanding: 24000, currency: 'JPY', forWho: ['Asha', 'Ben', 'Cy'] },
    { id: 's2', kind: 'stay', status: 'Confirmed', title: 'Paid inn', placeId: 'tokyo', start: '2026-12-18', end: '2026-12-19', total: 9000, outstanding: 0, currency: 'JPY', paidBy: 'Ben', forWho: ['Asha', 'Ben', 'Cy'] },
    { id: 'f1', kind: 'flight', status: 'Confirmed', title: 'Ben B', start: '2026-12-18', end: '2026-12-20', total: 50000, outstanding: 0, currency: 'INR', paidBy: 'Asha', forWho: ['Ben'] },
  ],
  things: [{ id: 't1', title: 'Museum', place: 'tokyo', kind: 'See', status: 'Want to', cost: 1000, note: '' }],
  expenses: [
    { id: 'x1', what: 'Inn deposit', amount: 6000, currency: 'JPY', inr: 3600, date: '2026-11-08', category: 'Stay', paidBy: 'Asha', payers: { Asha: 6000 }, split: 'equal', shares: { Asha: 1, Ben: 1, Cy: 1 }, booking: 's1' },
    { id: 'x2', what: "Ben's flight", amount: 50000, currency: 'INR', inr: 50000, date: '2026-11-08', category: 'Flights', payers: { Asha: 50000 }, split: 'equal', shares: { Ben: 1 }, booking: 'f1' },
    { id: 'x3', what: 'Ben paid Asha', amount: 20000, currency: 'INR', inr: 20000, date: '2026-11-10', category: 'Settlement', payment: true, payers: { Ben: 20000 }, split: 'exact', shares: { Asha: 20000 } },
  ],
  checklist: [
    { id: 'c1', text: 'Visa for each traveller', group: 'Documents', who: 'Everyone', due: '2026-11-16', done: false },
    { id: 'c2', text: 'Travel insurance', group: 'Documents', who: 'Everyone', due: '2026-11-15', done: true },
    { id: 'c3', text: 'Forex card', group: 'Money', who: 'Asha', due: '2026-11-22', done: false },
    { id: 'c4', text: 'Carry yen for Magome', group: 'Money', who: 'Everyone', due: '2026-12-19', done: false },
    { id: 'c5', text: 'Install trip apps', group: 'To-do', who: 'Ben', done: false },
  ],
  alerts: [
    { id: 'a1', title: 'Visa for all three', level: 'critical', resolved: false, body: 'Apply well ahead.' },
    { id: 'a2', title: 'Cash only at Magome', level: 'info', resolved: false, body: '' },
    { id: 'a3', title: 'Old worry', level: 'warning', resolved: true, body: '' },
  ],
};

describe('money on a trip', () => {
  it('a bank charge like a booking’s cost is asked about; Yes marks it paid by you and splits it in Settle up; Undo puts it back (8 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const tx = os.records.create({ object: 'transaction', data: { amount: 5500, kind: 'expense', category: 'other', date: '2026-12-08', merchant: 'BOOKING.COM' } });
    const ask = os.filings.forSource(tx.id).find((f) => f.kind === TRIP_CHARGE)!;
    expect(ask.label).toBe(`Is ₹5,500 Paid inn, for ${os.records.get(r.tripId)!.title}?`);
    const tx2 = os.records.create({ object: 'transaction', data: { amount: 5450, kind: 'expense', category: 'other', date: '2026-12-09', merchant: 'BOOKING.COM' } });
    const ask2 = os.filings.forSource(tx2.id).find((f) => f.kind === TRIP_CHARGE)!;
    const billId = confirmBookingCharge(os, ask.id)!;
    // The second charge's question for the same booking is closed by the first Yes.
    expect(os.filings.get(ask2.id)!.checked).toBe(true);
    const bill = os.records.get<{ amount: number; eventId?: string; split: { shares: Record<string, number> } }>(billId)!;
    expect(bill.data.amount).toBe(5500);
    expect(Object.keys(bill.data.split.shares)).toHaveLength(3);
    expect(os.records.get<{ share?: number }>(tx.id)!.data.share).toBeCloseTo(1833.33, 1);
    expect(os.records.get<{ paidBy?: string }>(bill.data.eventId!)!.data.paidBy).toBe('me');
    undoBookingCharge(os, ask.id);
    expect(os.records.get(billId)).toBeFalsy();
    expect(os.records.get<{ share?: number }>(tx.id)!.data.share).toBeUndefined();
  });

  it('a charge for a booking already in Settle up is tied to that Bill, paid by you; Undo puts back who paid (8 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const inn = os.records.query<{ sourceKey?: string }>('event', {}, { limit: 50 }).find((e) => e.data.sourceKey?.endsWith(':booking:s2'))!;
    const ben = t.data.personIds![0]!;
    const bill = makeBill(os, 'Paid inn', { amount: 9000, currency: 'JPY', rate: 0.6, date: '2026-11-20', split: { payers: { [ben]: 9000 }, method: 'equal', shares: { me: 1, [ben]: 1, [t.data.personIds![1]!]: 1 } }, tripId: t.id, groupId: t.data.groupId, eventId: inn.id });
    const tx = os.records.create({ object: 'transaction', data: { amount: 5450, kind: 'expense', category: 'other', date: '2026-12-08', merchant: 'Booking' } });
    const ask = os.filings.forSource(tx.id).find((f) => f.kind === TRIP_CHARGE)!;
    expect((ask.before as { billId?: string }).billId).toBe(bill.id);
    expect(confirmBookingCharge(os, ask.id)).toBe(bill.id);
    expect(os.records.get<{ split: { payers: Record<string, number> } }>(bill.id)!.data.split.payers).toEqual({ me: 9000 });
    expect(os.records.get<{ share?: number }>(tx.id)!.data.share).toBeCloseTo(1800, 0);
    undoBookingCharge(os, ask.id);
    expect(os.records.get<{ split: { payers: Record<string, number> } }>(bill.id)!.data.split.payers).toEqual({ [ben]: 9000 });
    expect(os.records.get<{ share?: number }>(tx.id)!.data.share).toBeUndefined();
  });

  it('a card charge like a spend you paid in Settle up is asked about; tied, Money counts only your share, once (19 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const ben = t.data.personIds![0]!;
    const ramen = makeBill(os, 'Ichiran', { amount: 6000, currency: 'JPY', rate: 0.6, date: '2026-12-08', category: 'food', split: { payers: { me: 6000 }, method: 'equal', shares: { me: 1, [ben]: 1 } }, tripId: t.id, groupId: t.data.groupId });
    const before = spendInRange(os, '2026-12-01', '2026-12-31');
    const tx = os.records.create({ object: 'transaction', data: { amount: 3720, kind: 'expense', category: 'food', date: '2026-12-08', merchant: 'ICHIRAN SHIBUYA' } });
    const ask = os.filings.forSource(tx.id).find((f) => f.kind === TRIP_CHARGE)!;
    expect((ask.before as { billId?: string; eventId?: string }).billId).toBe(ramen.id);
    expect(ask.label).toContain('Ichiran');
    expect(confirmBookingCharge(os, ask.id)).toBe(ramen.id);
    expect(os.records.get<{ share?: number }>(tx.id)!.data.share).toBeCloseTo(1800, 0);
    expect(Math.round(spendInRange(os, '2026-12-01', '2026-12-31'))).toBe(Math.round(before));
    undoBookingCharge(os, ask.id);
    expect(os.records.get<{ share?: number }>(tx.id)!.data.share).toBeUndefined();
    // A booking's spend you paid, the booking still showing some to pay: the charge is that spend.
    const beta = os.records.query<{ sourceKey?: string }>('event', {}, { limit: 50 }).find((e) => e.data.sourceKey?.endsWith(':booking:s2'))!;
    const inn = makeBill(os, 'Beta inn', { amount: 6000, currency: 'JPY', rate: 0.6, date: '2026-12-09', category: 'stays', split: { payers: { me: 6000 }, method: 'equal', shares: { me: 1, [ben]: 1 } }, tripId: t.id, groupId: t.data.groupId, eventId: beta.id });
    const tx2 = os.records.create({ object: 'transaction', data: { amount: 3598, kind: 'expense', category: 'travel', date: '2026-12-09', merchant: 'Airbnb' } });
    expect((os.filings.forSource(tx2.id).find((f) => f.kind === TRIP_CHARGE)!.before as { billId?: string }).billId).toBe(inn.id);
  });

  it('a payment you tie by hand to a spend: the nearest ones offered, only your share counts, a question about it answered, Undo (19 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const ben = t.data.personIds![0]!;
    const nara = makeBill(os, 'Nara Stay', { amount: 16200, currency: 'INR', date: '2026-12-14', category: 'stays', split: { payers: { me: 16200 }, method: 'equal', shares: { me: 1, [ben]: 1, [t.data.personIds![1]!]: 1 } }, tripId: t.id, groupId: t.data.groupId });
    const air = os.records.create({ object: 'transaction', title: 'Airbnb', data: { amount: 16191.5, kind: 'expense', category: 'travel', date: '2026-12-14', merchant: 'Airbnb' } });
    os.filings.setChecked(os.filings.forSource(air.id)[0]!.id); // asked before and put aside: no new question
    const near = os.records.create({ object: 'transaction', title: 'Hotel', data: { amount: 17500, kind: 'expense', category: 'travel', date: '2026-12-15' } });
    os.records.create({ object: 'transaction', title: 'Far', data: { amount: 16200, kind: 'expense', category: 'travel', date: '2026-12-25' } });
    expect(chargesFor(os, nara.id).map((x) => x.id)).toEqual([air.id, near.id]);
    const undo = tieCharge(os, air.id, nara.id)!;
    expect(os.records.get<{ share?: number }>(air.id)!.data.share).toBe(5400);
    expect(chargesFor(os, nara.id).map((x) => x.id)).toEqual([near.id]);
    undo();
    expect(os.records.get<{ share?: number }>(air.id)!.data.share).toBeUndefined();
    expect(os.links.forEntity(nara.id, 'pays')).toEqual([]);
  });

  it('several paid, paid over time and a part payback toward one spend (19 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const ben = t.data.personIds![0]!;
    // ₹1,600 dinner: you paid 1,000 and Ben 600; you owe 1,000, Ben 600, so nobody owes anyone.
    const both = makeBill(os, 'Dinner', { amount: 1600, date: '2026-12-19', tripId: t.id, split: { payers: { me: 1000, [ben]: 600 }, method: 'exact', shares: { me: 1000, [ben]: 600 } } });
    expect(splitProblem(1600, both.data.split)).toBeNull();
    // You paid ₹1,600; Ben owes 600 and paid 500 back on the spot.
    const net0 = tripBalances(os, t).net[ben] ?? 0;
    const din = makeBill(os, 'Ramen', { amount: 1600, date: '2026-12-19', tripId: t.id, split: { payers: { me: 1600 }, method: 'exact', shares: { me: 1000, [ben]: 600 } } });
    makePayment(os, ben, 'me', 500, { date: '2026-12-19', tripId: t.id, forBill: din.id });
    expect(paidBackOn(os, os.records.get(din.id)!)).toEqual({ [ben]: 500 });
    expect((tripBalances(os, t).net[ben] ?? 0) - net0).toBeCloseTo(-100);
    // A ₹15,000 stay you pay over time: ₹5,000 now, the rest later. Money counts your share as you pay.
    const stay = makeBill(os, 'Machiya', { amount: 15000, date: '2026-12-20', tripId: t.id, category: 'stay', split: { payers: { me: 15000 }, method: 'equal', shares: { me: 1, [ben]: 1 } } });
    const before = spendInRange(os, '2026-12-20', '2027-01-31');
    addInstalment(os, stay.id, 5000, '2026-12-20');
    expect(paidSoFar(os.records.get(stay.id)!.data as never)).toBe(5000);
    expect(before - spendInRange(os, '2026-12-20', '2027-01-31')).toBeCloseTo(5000); // 7,500 share, 2,500 of it paid
    addInstalment(os, stay.id, 10000, '2027-01-05');
    expect(spendInRange(os, '2027-01-01', '2027-01-31')).toBeCloseTo(5000);
    expect(spendInRange(os, '2026-12-20', '2027-01-31')).toBeCloseTo(before);
  });

  it('exports the trip as a spreadsheet, a line a spend or payback with each share (20 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const ben = t.data.personIds![0]!;
    makeBill(os, 'Dinner, "late"', { amount: 1600, date: '2026-12-19', tripId: t.id, split: { payers: { me: 1600 }, method: 'exact', shares: { me: 1000, [ben]: 600 } } });
    const csv = tripCsv(os, t, (p) => (p === 'me' ? 'You' : 'Ben')).split('\n');
    expect(csv[0]).toContain("Date,What,Category,Kind,Amount,Currency,₹ value,Paid by,You's share,Ben's share");
    expect(csv.find((l) => l.includes('Dinner'))).toBe('2026-12-19,"Dinner, ""late""",other,Spend,1600,INR,1600,You 1600,1000,600' + ',0'.repeat(t.data.personIds!.length - 1) + ',');
  });

  it('totals the spends by category and by person, and each day by category (20 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const ben = t.data.personIds![0]!;
    const day = t.data.startDate!;
    const before = spendTotals(os, t);
    const dayBefore = costByDay(os, t).find((d) => d.day === day)!.cats.transport ?? 0;
    makeBill(os, 'Taxi', { amount: 900, date: day, category: 'transport', tripId: t.id, split: { payers: { [ben]: 900 }, method: 'exact', shares: { me: 300, [ben]: 600 } } });
    const after = spendTotals(os, t);
    expect(after.total - before.total).toBeCloseTo(900);
    expect((after.byCat.transport ?? 0) - (before.byCat.transport ?? 0)).toBeCloseTo(900);
    expect(after.people.me!.share - before.people.me!.share).toBeCloseTo(300);
    expect(after.people[ben]!.paid - before.people[ben]!.paid).toBeCloseTo(900);
    expect((after.people[ben]!.byCat.transport ?? 0) - (before.people[ben]!.byCat.transport ?? 0)).toBeCloseTo(600);
    expect(costByDay(os, t).find((d) => d.day === day)!.cats.transport! - dayBefore).toBeCloseTo(900);
  });

  it('an IC card: cash top-ups are never spending, your spends with it come off, a reading shows what you forgot to log (19 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const ben = t.data.personIds![0]!;
    let now = 1_000;
    topUpIc(os, t.id, 5000, now++);
    const spend = (amount: number, payers: Record<string, number>, paidWith: string, sourceKey?: string) =>
      os.records.create({ object: 'bill', title: 'x', createdAt: now++, data: { kind: 'spend', amount, currency: 'JPY', rate: 0.6, date: '2026-12-19', category: 'transport', paidWith, sourceKey, tripId: t.id, split: { payers, method: 'equal', shares: { me: 1 } } } } as never);
    spend(400, { me: 400 }, 'ic');
    spend(300, { [ben]: 300 }, 'ic'); // Ben's own card: not yours
    spend(900, { me: 900 }, 'cash');
    expect(icCard(os, t)).toMatchObject({ balance: 4600, toppedUp: 5000, spent: 400, gap: 0, used: true });
    const money = spendInRange(os, '2026-12-01', '2026-12-31');
    const { gap } = checkIc(os, t, 3800, now++);
    expect(gap).toBe(800);
    expect(icCard(os, t)).toMatchObject({ balance: 3800, gap: 800 });
    spend(800, { me: 800 }, 'ic', `${IC_GAP}1`); // logged from the gap: already in what the card showed
    closeIcGap(os, t.id);
    expect(icCard(os, t)).toMatchObject({ balance: 3800, gap: 0, spent: 1200 });
    spend(200, { me: 200 }, 'ic');
    topUpIc(os, t.id, 1000, now++);
    expect(icCard(os, t).balance).toBe(4600);
    expect(spendInRange(os, '2026-12-01', '2026-12-31')).toBeGreaterThan(money); // what you logged counts; the top-ups never do
  });

  it('says what is left of the total while each part is typed (24 Dec)', () => {
    const say = (method: 'exact' | 'percent' | 'shares', shares: Record<string, number>) => splitLeft(2000, { method, shares }, (n) => `₹${n}`)?.text;
    expect(say('exact', { a: 100, b: 0 })).toBe('₹1900 left of ₹2000');
    expect(say('exact', { a: 100, b: 1900 })).toBe('Adds up to ₹2000');
    expect(say('exact', { a: 100, b: 2000 })).toBe('₹100 over ₹2000');
    expect(say('percent', { a: 40 })).toBe('60% (₹1200) left of ₹2000');
    expect(say('shares', { a: 1 })).toBeUndefined();
  });

  it('several IC cards: each its own balance; a receipt finds its card by digits, then by what it had left, else asks (24 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    let now = Date.parse('2026-12-19T03:00:00Z');
    const pay = (amount: number, card?: string, date = '2026-12-19') =>
      os.records.create({ object: 'bill', title: 'x', createdAt: now++, data: { kind: 'spend', amount, currency: 'JPY', rate: 0.6, date, category: 'food', paidWith: 'ic', icCard: card, tripId: t.id, split: { payers: { me: amount }, method: 'equal', shares: { me: 1 } } } } as never);
    // The card there was before: its top-ups and spends stay its own.
    topUpIc(os, t.id, 3000, now++);
    pay(500);
    expect(icCardFor(os, t, { last4: '1234', amount: 100 })).toBe(FIRST_IC);
    saveIcCard(os, t.id, { id: FIRST_IC, name: 'Suica', last4: '1234' });
    expect(icCardFor(os, t, { last4: '5678', amount: 100 })).toBe('new');
    const { id: pasmo, undo } = saveIcCard(os, t.id, { name: 'Pasmo' });
    topUpIc(os, t.id, 1000, now++, pasmo);
    pay(200, pasmo);
    expect([icCard(os, t).balance, icCard(os, t, pasmo).balance]).toEqual([2500, 800]);
    expect(lastIcCard(os, t)).toBe(pasmo);
    expect(icCardFor(os, t, { last4: '1234', amount: 100 })).toBe(FIRST_IC);
    expect(icCardFor(os, t, { balance: 700, amount: 100 })).toBe(pasmo);
    expect(icCardFor(os, t, { amount: 100 })).toBeNull();
    // The printed balance becomes the card's; the other card is untouched.
    pay(100, pasmo);
    expect(checkIc(os, t, 650, now++, pasmo).gap).toBe(50);
    expect([icCard(os, t).balance, icCard(os, t, pasmo).balance]).toEqual([2500, 650]);
    expect([icUsedAfter(os, t, pasmo, '2026-12-18'), icUsedAfter(os, t, pasmo, '2026-12-19')]).toEqual([true, false]);
    undo();
    expect(icCards(os, t.id).map((c) => c.name)).toEqual(['Suica']);
  });

  it('a paid booking whose spend is in Settle up already offers that spend, not a second one; tied, it counts once (15 Dec)', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    const bill = makeBill(os, 'Our inn', { amount: 5420, currency: 'INR', date: '2026-11-20', category: 'stays', split: { payers: { me: 5420 }, method: 'equal', shares: { me: 1, [t.data.personIds![0]!]: 1 } }, tripId: t.id, groupId: t.data.groupId });
    const [inn] = notInSettleUp(os, t);
    expect(inn!.same).toEqual({ id: bill.id, title: 'Our inn' });
    const paid = () => projectedOf(tripLedger(os, t)).paid;
    const before = paid();
    os.records.update(bill.id, { data: { eventId: inn!.e.id } });
    expect(notInSettleUp(os, t)).toEqual([]);
    expect(Math.round(before - paid())).toBe(5400);
  });

  it('keeps the trip app’s rate for every currency (dollars for an eSIM), not only the local one', () => {
    const r = importTripApp(os, { ...snap, meta: { ...snap.meta, fx: { JPY: 0.6, USD: 92.85 } } }, { me: 'Asha' });
    const t = os.records.get<TripData>(r.tripId)!;
    expect([rateFor(t, 'JPY'), rateFor(t, 'USD'), rateFor(t, 'GBP')]).toEqual([0.6, 92.85, null]);
  });

  it('an expense you deleted stays deleted when the trip is imported again', () => {
    importTripApp(os, snap, { me: 'Asha' });
    const bills = () => os.records.query<{ sourceKey?: string }>('bill', {}, { limit: 50 });
    const one = bills()[0]!;
    os.records.delete(one.id);
    expect(importTripApp(os, snap, { me: 'Asha' })).toMatchObject({ bills: 2 });
    expect(bills().some((b) => b.data.sourceKey === one.data.sourceKey)).toBe(false);
  });

  it('the group, Bills from the expenses, the ledger’s three levels, each person’s projected, where it goes', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    expect(r).toMatchObject({ bills: 3 });
    const t = os.records.get<TripData>(r.tripId)!;
    const group = os.records.get<{ kind?: string; memberIds?: string[] }>(t.data.groupId!)!;
    expect(group.data.kind).toBe('trip');
    expect(group.data.memberIds).toEqual(t.data.personIds);
    const [ben, cy] = t.data.personIds!;
    const now = new Date('2026-11-16T09:00:00').getTime();
    const items = tripLedger(os, t, now);
    // Inn: its paid part is a Bill (the deposit), so only the Bill counts as paid; the rest is booked. Paid inn: paid, no Bill.
    expect(items.map((i) => [i.label, i.level, Math.round(i.inr)])).toEqual([
      ['Inn', 'booked', 14400],
      ['Paid inn', 'paid', 5400],
      ["Ben's flight", 'paid', 50000],
      ['Inn deposit', 'paid', 3600],
      ['Museum', 'estimate', 1800],
      ['2 days × 5,000 a person', 'estimate', 18000],
    ]);
    const mine = projectedOf(items, 'me');
    expect(mine).toMatchObject({ paid: 3000, booked: 4800, estimate: 6600 });
    // Paying for someone else: Ben's flight is all his.
    expect(projectedOf(items, ben).paid).toBe(53000);
    expect(byCategory(items, 'me').map((c) => [c.cat, Math.round(c.inr)])).toEqual([['stays', 7800], ['daily', 6000], ['things', 600]]);
    expect(Math.round(projectedOf(items).total)).toBe(93200);
    // Settle up, for the whole group: Asha paid the deposit and Ben's flight; Ben paid 20,000 back.
    const b = tripBalances(os, t);
    expect(b.net).toEqual({ me: 32400, [ben!]: -31200, [cy!]: -1200 });
    expect(b.debts).toEqual([{ from: ben, to: 'me', amount: 31200 }, { from: cy, to: 'me', amount: 1200 }]);
    // The paid inn has no Bill yet: offered to add.
    expect(notInSettleUp(os, t).map((x) => [x.e.title, x.amount])).toEqual([['Stay · Paid inn', 9000]]);
    importTripApp(os, snap, { me: 'Asha' });
    expect(os.records.query('bill')).toHaveLength(3);
    expect(os.records.query('group')).toHaveLength(1);
  });
});

const road: TripAppSnapshot = {
  format: TRIP_APP_FORMAT,
  key: 'road',
  destination: 'Japan',
  meta: { travellers: ['Asha', 'Ben'], start: '2026-12-18', end: '2026-12-21', fx: { JPY: 0.5 }, budgetPP: 100000, dailyPP: 4000 },
  places: [{ id: 'a', name: 'Alpha', kind: 'stop', order: 1 }, { id: 'b', name: 'Beta', kind: 'stop', order: 2 }],
  bookings: [
    { id: 's1', kind: 'stay', status: 'Confirmed', title: 'Alpha inn', placeId: 'a', start: '2026-12-18', end: '2026-12-20', total: 40000, outstanding: 40000, currency: 'JPY', forWho: ['Asha', 'Ben'] },
    { id: 's2', kind: 'stay', status: 'Confirmed', title: 'Beta inn', placeId: 'b', start: '2026-12-20', end: '2026-12-21', total: 10000, outstanding: 4000, currency: 'JPY', forWho: ['Asha', 'Ben'] },
    { id: 's3', kind: 'stay', status: 'Cancelled', title: 'Old inn', placeId: 'b', start: '2026-12-20', end: '2026-12-21', total: 6000, outstanding: 0, currency: 'JPY', forWho: ['Asha', 'Ben'] },
  ],
  transport: [
    { id: 'j1', date: '2026-12-20', from: 'Alpha', fromId: 'a', to: 'Beta', toId: 'b', mode: 'Train', costPP: 30000, costCur: 'JPY' },
    { id: 'j2', date: '2026-12-21', from: 'Beta', fromId: 'b', to: 'Gamma', mode: 'Bus', costPP: 26000, costCur: 'JPY' },
  ],
  things: [
    { id: 't1', title: 'Tower', place: 'a', kind: 'See', status: 'Planned', cost: 2000, day: '2026-12-19' },
    { id: 't2', title: 'Garden', place: 'a', kind: 'See', status: 'Want to', cost: 600 },
    { id: 't3', title: 'Market', place: 'b', kind: 'Shop', status: 'Want to' },
    { id: 't4', title: 'Shrine', place: 'b', kind: 'See', status: 'Want to', cost: 0 },
  ],
  expenses: [{ id: 'x1', what: 'Lunch', amount: 3000, currency: 'JPY', inr: 1500, date: '2026-12-19', category: 'Food', payers: { Ben: 3000 }, split: 'equal', shares: { Asha: 1, Ben: 1 } }],
};

describe('the Budget page’s reading of the ledger', () => {
  it('cost by day: the allowance, each night’s stay, the fares and things planned, and what was spent; for one person or everyone', () => {
    const t = os.records.get<TripData>(importTripApp(os, road, { me: 'Asha' }).tripId)!;
    const mine = costByDay(os, t, 'me');
    expect(mine.map((d) => d.day)).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']);
    // 18th: allowance 2,000 + half of one Alpha night (20,000 yen × 0.5 / 2) = 5,000.
    expect(mine.map((d) => [Math.round(d.allowance), Math.round(d.stay), Math.round(d.fares), Math.round(d.things), Math.round(d.spent)])).toEqual([
      [2000, 5000, 0, 0, 0],
      [2000, 5000, 0, 1000, 750],
      [2000, 2500, 15000, 0, 0],
      [2000, 0, 13000, 0, 0],
    ]);
    expect(mine[2]).toMatchObject({ moving: true, projected: 19500 });
    expect(mine[3]!.stopId).toBeNull();
    const all = costByDay(os, t);
    expect(Math.round(all[2]!.projected)).toBe(39000);
    expect(Math.round(all[1]!.spent)).toBe(1500);
  });

  it('what was spent on a stay counts on each of its nights, as its projected cost does (19 Dec)', () => {
    const t = os.records.get<TripData>(importTripApp(os, road, { me: 'Asha' }).tripId)!;
    const alpha = os.records.query<{ sourceKey?: string }>('event', {}, { limit: 50 }).find((e) => e.data.sourceKey?.endsWith(':booking:s1'))!;
    const ben = t.data.personIds![0]!;
    makeBill(os, 'Alpha inn', { amount: 40000, currency: 'JPY', rate: 0.5, date: '2026-11-02', category: 'stays', split: { payers: { me: 40000 }, method: 'equal', shares: { me: 1, [ben]: 1 } }, tripId: t.id, groupId: t.data.groupId, eventId: alpha.id });
    expect(costByDay(os, t, 'me').map((d) => Math.round(d.spent))).toEqual([5000, 5750, 0, 0]);
    expect(Math.round(costByDay(os, t)[0]!.spent)).toBe(10000);
    const d18 = daySpend(os, t, '2026-12-18');
    expect([Math.round(d18.total), d18.bills.map((x) => x.bill.title)]).toEqual([10000, ['Alpha inn']]);
  });

  it('a day’s spends: the group’s total, what each paid and their part, every spend that day, paybacks left out (18 Dec)', () => {
    const t = os.records.get<TripData>(importTripApp(os, road, { me: 'Asha' }).tripId)!;
    const asha = tripParties(t).find((p) => p !== 'me')!;
    const before = daySpend(os, t, '2026-12-21');
    expect(before.bills).toEqual([]);
    makeBill(os, 'Ramen', { amount: 3000, currency: 'JPY', rate: 0.5, date: '2026-12-21', tripId: t.id, split: { payers: { [asha]: 3000 }, method: 'exact', shares: { me: 1000, [asha]: 2000 } } });
    makeBill(os, 'Taxi', { amount: 400, date: '2026-12-21', tripId: t.id, split: { payers: { me: 400 }, method: 'equal', shares: { me: 1, [asha]: 1 } } });
    makePayment(os, 'me', asha, 500, { date: '2026-12-21', tripId: t.id });
    const d = daySpend(os, t, '2026-12-21');
    expect(Math.round(d.total)).toBe(1900);
    expect(d.bills.map((x) => [x.bill.title, Math.round(x.inr), x.payer])).toEqual([['Ramen', 1500, asha], ['Taxi', 400, 'me']]);
    expect(d.people.map((x) => [x.party, Math.round(x.paid), Math.round(x.part)])).toEqual([['me', 400, 700], [asha, 1500, 1200]]);
  });

  it('insights only when the data supports them: the priciest day, the rail pass check, the dearest stop, what is spare', () => {
    const t = os.records.get<TripData>(importTripApp(os, road, { me: 'Asha' }).tripId)!;
    const now = new Date('2026-11-16T09:00:00').getTime();
    const days = costByDay(os, t, 'me');
    const items = tripLedger(os, t, now);
    const ins = moneyInsights(os, t, days, items, 'me', now);
    expect(ins.map((i) => i.kind)).toEqual(['priciest', 'railpass', 'stops', 'spare']);
    expect(ins[0]).toMatchObject({ kind: 'priciest', day: '2026-12-20', fares: 15000 });
    expect(ins[1]).toEqual({ kind: 'railpass', pass: JR_PASS_7, fares: 56000, payOff: true, buses: 1 });
    const beta = ins[2]!.kind === 'stops' ? ins[2]! : null;
    expect(os.records.get(beta!.dearStopId)!.title).toBe('Beta');
    expect(os.records.get(beta!.cheapStopId!)!.title).toBe('Alpha');
    // A trip with no dates and no journeys has nothing to say.
    const bare = os.records.create<TripData>({ object: 'trip', data: { destination: 'Goa' } });
    expect(moneyInsights(os, bare, costByDay(os, bare), [], 'me', now)).toEqual([]);
  });

  it('lines per booking with how much is paid, things that cost, refunds still to come', () => {
    const t = os.records.get<TripData>(importTripApp(os, road, { me: 'Asha' }).tripId)!;
    const items = tripLedger(os, t, new Date('2026-11-16T09:00:00').getTime());
    expect(categoryLines(items.filter((i) => i.cat === 'stays'), 'me').map((l) => [l.label, l.sub, l.word, Math.round(l.inr)])).toEqual([
      ['Alpha inn', '2 nights', 'To pay', 10000],
      ['Beta inn', '1 night', 'Part paid', 2500],
    ]);
    const c = thingsCost(os, t.id);
    expect(c.planned).toMatchObject({ count: 1, names: ['Tower'], cost: 2000 });
    expect(c.want).toMatchObject({ count: 2, names: ['Garden', 'Market'], cost: 600, unknown: 1 });
    expect(pendingRefunds(os, t).map((r) => [r.e.title, r.inr, r.each])).toEqual([['Stay · Old inn', 3000, 1500]]);
    // Marked back: it leaves the list; Undo brings it back.
    const undo = markRefunded(os, pendingRefunds(os, t)[0]!.e.id);
    expect(pendingRefunds(os, t)).toEqual([]);
    undo();
    expect(pendingRefunds(os, t)).toHaveLength(1);
  });
});

describe('prep', () => {
  it('the checklist in sections with its filters, ready to fly, the notes critical first, the emergency numbers', () => {
    const r = importTripApp(os, snap, { me: 'Asha' });
    expect(r).toMatchObject({ tasks: 5, notes: 3 });
    const t = os.records.get<TripData>(r.tripId)!;
    const items = checklistOf(os, t.id);
    expect(sectionsOf(items).map((g) => [g.section, g.items.length])).toEqual([['documents', 2], ['money', 2], ['to-do', 1]]);
    const now = new Date('2026-11-17T09:00:00').getTime();
    expect(filterChecklist(items, 'overdue', t, now).map((x) => x.title)).toEqual(['Visa for each traveller']);
    expect(filterChecklist(items, 'week', t, now).map((x) => x.title)).toEqual(['Forex card']);
    expect(filterChecklist(items, 'during', t, now).map((x) => x.title)).toEqual(['Carry yen for Magome']);
    expect(filterChecklist(items, 'nodate', t, now).map((x) => x.title)).toEqual(['Install trip apps']);
    expect(readyToFly(items, now)).toMatchObject({ done: 1, total: 5, overdue: 1 });
    expect(items.find((x) => x.title === 'Install trip apps')!.data.personIds!.map((id) => os.records.get(id)!.title)).toEqual(['Ben']);
    expect(notesOf(os, t.id).map((n) => [n.title, n.data.priority])).toEqual([['Visa for all three', 'urgent'], ['Cash only at Magome', 'low']]);
    expect(emergencyFor(t)).toMatchObject({ police: '110', ambulance: '119' });
    importTripApp(os, snap, { me: 'Asha' });
    expect(os.records.query('task')).toHaveLength(8);
  });
});
