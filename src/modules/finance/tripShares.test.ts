import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { dailySpend, spendByCategory, spendInRange, tripShares } from './lib';
import { accountType, transactionType } from './types';
import { billType } from './bills';

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [{ id: 'finance', name: 'F', version: '1', description: '', icon: 'x', color: '#000', objects: [accountType, transactionType, billType] }], registry: new Registry() });
});
afterEach(() => os.db.close());

describe('Trip spends on Money (19 Dec)', () => {
  const bill = (date: string, amount: number, inr: number, payers: Record<string, number>, shares: Record<string, number>, category = 'food', tripId: string | null = 'trip1') =>
    os.records.create({ object: 'bill', title: 'x', data: { kind: 'spend', amount, currency: 'JPY', inr, date, category, tripId: tripId ?? undefined, split: { payers, method: 'exact', shares } } }).id;

  it('your share of a trip spend counts, whoever paid; one tied to a bank payment counts there once', () => {
    os.records.create({ object: 'transaction', data: { date: '2026-12-10', amount: 500, category: 'food', kind: 'expense' } });
    bill('2026-12-10', 3000, 1800, { a: 3000 }, { me: 1000, a: 2000 }); // a friend paid: your ₹600
    bill('2026-12-11', 2000, 1200, { me: 2000 }, { me: 2000 }, 'stays'); // your own, cash: ₹1200, Travel
    bill('2026-12-11', 1000, 600, { me: 1000 }, { a: 1000 }); // not yours: nothing
    bill('2026-12-11', 1000, 600, { me: 1000 }, { me: 1000 }, 'food', null); // not a trip's: left to Udhari
    const tied = bill('2026-12-12', 4000, 2400, { me: 4000 }, { me: 2000, a: 2000 });
    const tx = os.records.create({ object: 'transaction', data: { date: '2026-12-12', amount: 2400, share: 1200, category: 'food', kind: 'expense' } });
    os.links.link(tx.id, tied, 'pays', {}, 'user');
    const p = os.records.create({ object: 'bill', title: 'back', data: { kind: 'payment', amount: 600, currency: 'INR', date: '2026-12-12', tripId: 'trip1', split: { payers: { me: 600 }, method: 'exact', shares: { a: 600 } } } });
    expect(p.id).toBeTruthy(); // a payback is never spending

    expect(spendInRange(os, '2026-12-01', '2026-12-31')).toBe(500 + 600 + 1200 + 1200);
    expect(spendInRange(os, '2026-12-01', '2026-12-31', 'travel')).toBe(1200);
    expect(spendByCategory(os, '2026-12-01', '2026-12-31').map((c) => [c.category, c.total, c.count]).sort()).toEqual([['food', 2300, 3], ['travel', 1200, 1]]);
    expect(dailySpend(os, '2026-12-10', '2026-12-12').map((d) => d.total)).toEqual([1100, 1200, 1200]);
  });
});
