import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { crmModule } from '../crm';
import { financeModule, makeBill } from '../finance';
import { balances } from '../finance/split';
import { spendQuery } from '../finance/spend';
import { projectsModule } from '../projects';
import { placesModule } from '../places';
import { costByDay, dayMoney, dayStands, lookThrough, projectedOf, spendRows, travelModule, tripBalances, tripLedger, type TripData } from '.';

/** The day's budget, the ceiling, estimates that end with the day, and looking through the spends (23 Dec). */

let os: LifeOSContext;
let trip: string;
let ben: string;
const NOW = new Date('2026-12-12T12:00:00').getTime();
const t = () => os.records.get<TripData>(trip)!;
const est = (now: number) => Math.round(projectedOf(tripLedger(os, t(), now).filter((i) => i.level === 'estimate')).total);

beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule, projectsModule, placesModule, travelModule], registry: new Registry() });
  ben = os.records.create({ object: 'person', title: 'Ben', data: {} }).id;
  // Five days, 10 to 14 December, two people, ₹1,000 a day each, ₹10,000 the cap each.
  trip = os.records.create({ object: 'trip', title: 'Goa', data: { destination: 'Goa', startDate: '2026-12-10', endDate: '2026-12-14', personIds: [ben], budget: 10000, dailyAllowance: 1000, localCurrency: 'INR', fxRate: 1 } }).id;
});
afterEach(() => os.db.close());

const spend = (title: string, date: string, amount: number, payer: string, category = 'food') =>
  makeBill(os, title, { amount, date, category, tripId: trip, split: { payers: { [payer]: amount }, method: 'equal', shares: { me: 1, [ben]: 1 } } });

describe('estimates are only what is still ahead', () => {
  it('a finished day leaves the estimate, and today’s spends come off today’s', () => {
    const at = (d: string) => new Date(`${d}T12:00:00`).getTime();
    expect(est(at('2026-12-12'))).toBeLessThan(est(at('2026-12-11')));
    const before = est(NOW);
    spend('Yesterday', '2026-12-11', 3000, 'me');
    expect(est(NOW)).toBe(before);
    spend('Lunch', '2026-12-12', 800, 'me');
    expect(est(NOW)).toBe(before - 800);
  });

  it('a finished day stands at what was spent on it, one ahead at its plan', () => {
    spend('Dinner', '2026-12-10', 600, 'me');
    const days = costByDay(os, t());
    expect(days.map((d) => Math.round(dayStands(d, '2026-12-12')))).toEqual([600, 0, 2000, 2000, 2000]);
  });
});

describe('the day’s budget and the ceiling', () => {
  it('a day’s own budget wins over every day’s; the ceiling is the cap less what is spent, over the days left', () => {
    spend('Dinner', '2026-12-10', 4000, 'me');
    spend('Lunch', '2026-12-12', 600, ben);
    expect(dayMoney(os, t(), 'me', NOW)).toMatchObject({ day: '2026-12-12', started: true, spent: 300, budget: 1000, daysLeft: 3 });
    expect(dayMoney(os, t(), 'me', NOW)!.ceiling).toMatchObject({ cap: 10000, before: 2000, toPay: 0, plans: 0 });
    expect(dayMoney(os, t(), 'me', NOW)!.ceiling!.perDay).toBeCloseTo(8000 / 3);
    expect(dayMoney(os, t(), undefined, NOW)).toMatchObject({ spent: 600, budget: 2000 });
    os.records.update<TripData>(trip, { data: { dayBudgets: { '2026-12-12': 1500 } } }, 'user');
    expect(dayMoney(os, t(), 'me', NOW)!.budget).toBe(1500);
    expect(dayMoney(os, t(), 'me', new Date('2026-12-13T12:00:00').getTime())!.budget).toBe(1000);
    expect(dayMoney(os, t(), 'me', new Date('2026-12-20T12:00:00').getTime())).toBeNull();
  });
});

describe('looking through the spends', () => {
  it('by person, category and day in any mix, as what they paid or their share', () => {
    spend('Dinner', '2026-12-10', 4000, 'me');
    spend('Lunch', '2026-12-12', 600, ben);
    spend('Taxi', '2026-12-12', 200, ben, 'transport');
    const rows = spendRows(os, t(), NOW);
    expect(lookThrough(rows, {}).total).toBe(4800);
    const food = lookThrough(rows, { cat: 'food' });
    expect(food.total).toBe(4600);
    expect(food.people).toEqual({ me: { share: 2300, paid: 4000 }, [ben]: { share: 2300, paid: 600 } });
    expect(food.cats).toEqual({ food: 4600, transport: 200 });
    const bens = lookThrough(rows, { who: ben, by: 'paid', cat: 'food' });
    expect([bens.total, bens.list.map((x) => x.row.title)]).toEqual([600, ['Lunch']]);
    expect(lookThrough(rows, { who: ben, by: 'share' }).total).toBe(2400);
    expect(lookThrough(rows, { day: '2026-12-12', who: 'me' }).total).toBe(400);
  });
});

describe('Money and the trip agree', () => {
  it('a spend in yen with no rate of its own counts at the trip’s rate in who owes whom and in Spend', () => {
    os.records.update<TripData>(trip, { data: { localCurrency: 'JPY', fxRate: 0.6 } }, 'user');
    os.records.create({ object: 'bill', title: 'Bus', data: { kind: 'spend', amount: 10000, currency: 'JPY', date: '2026-12-10', category: 'transport', tripId: trip, split: { payers: { me: 10000 }, method: 'equal', shares: { me: 1, [ben]: 1 } } } });
    expect(balances(os)).toEqual([{ personId: ben, amount: 3000 }]);
    expect(tripBalances(os, t()).net.me).toBe(3000);
    expect(spendQuery(os, { period: 'month', kind: 'spending' }, new Date(NOW)).total).toBe(3000);
  });
});
