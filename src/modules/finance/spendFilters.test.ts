import { afterEach, beforeEach, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { crmModule } from '../crm';
import { financeModule } from '.';
import { spendQuery } from './spend';

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule], registry: new Registry() });
});
afterEach(() => os.db.close());

it('Spend by trip, by person and by dates of your own (23 Dec)', () => {
  const ben = os.records.create({ object: 'person', title: 'Ben', data: {} }).id;
  const tx = (merchant: string, date: string, amount: number, more = {}) => os.records.create({ object: 'transaction', title: merchant, data: { merchant, date, amount, category: 'food', kind: 'expense', ...more } }).id;
  tx('Home', '2026-12-02', 500);
  const flight = tx('Flight', '2026-12-05', 3000, { share: 1500 });
  const bill = (title: string, amount: number) => os.records.create({ object: 'bill', title, data: { kind: 'spend', amount, currency: 'INR', inr: amount, date: '2026-12-11', category: 'food', tripId: 'trip1', split: { payers: { [ben]: amount }, method: 'equal', shares: { me: 1, [ben]: 1 } } } }).id;
  bill('Ramen', 800);
  os.links.link(flight, bill('Flight', 3000), 'pays', {}, 'user');
  const now = new Date('2026-12-19T12:00:00');
  const q = (more: object) => spendQuery(os, { period: 'month', kind: 'spending', ...more }, now);
  expect(q({}).total).toBe(500 + 1500 + 400);
  expect(q({ trip: 'home' }).items.map((x) => x.title)).toEqual(['Home']);
  // A payment tied to a trip spend is that trip's, at your share, once.
  expect([q({ trip: 'trip1' }).total, q({ trip: 'trip1' }).count]).toEqual([1900, 2]);
  expect(q({ personId: ben }).total).toBe(1900);
  expect(q({ personId: ben }).people).toEqual([{ id: ben, title: 'Ben', total: 1900 }]);
  expect(q({ range: { from: '2026-12-03', to: '2026-12-06' } }).total).toBe(1500);
  expect(q({ range: { from: '2026-12-06' } }).total).toBe(400);
});
