import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { bus } from '@core/events/bus';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import type { ObjectRecord } from '@core/domain/types';
import { crmModule } from '../crm';
import { financeModule, makeBill } from '../finance';
import { spendQuery } from '../finance/spend';
import { placesModule } from '../places';
import { projectsModule } from '../projects';
import { costByDay, dropReceipt, keepReceipt, spendRows, travelModule, tripBalances, tripBills, tripLedger, waitingReceipts, type TripData } from '.';

/** 27 Dec, Rutvij: "everything on money runs slow". Reads must not grow with the trip. */

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule, projectsModule, placesModule, travelModule], registry: new Registry() });
});
afterEach(() => os.db.close());

const spend = (tripId: string, i: number) => makeBill(os, `Spend ${i}`, { amount: 1000, currency: 'INR', date: '2026-12-20', category: 'food', tripId, split: { payers: { me: 1000 }, method: 'equal', shares: { me: 1 } } });

function trip(size: number): ObjectRecord<TripData> {
  const id = os.records.create({ object: 'trip', title: `Trip ${size}`, data: { destination: 'Japan', startDate: '2026-12-15', endDate: '2026-12-30', localCurrency: 'JPY', fxRate: 0.58 } }).id;
  for (let i = 0; i < size; i++) {
    spend(id, i);
    os.records.create({ object: 'event', title: `Train ${i}`, data: { kind: 'journey', tripId: id, startAt: Date.parse('2026-12-20T10:00:00') + i * 3_600_000, fare: 500 } });
  }
  return os.records.get<TripData>(id)!;
}

function reads(work: () => void): number {
  const all = vi.spyOn(os.db, 'all');
  const get = vi.spyOn(os.db, 'get');
  work();
  const n = all.mock.calls.length + get.mock.calls.length;
  all.mockRestore();
  get.mockRestore();
  return n;
}

describe('what Money reads', () => {
  it('is the same for a long trip as for a short one', () => {
    const work = (t: ObjectRecord<TripData>) => () => void [tripLedger(os, t), costByDay(os, t, 'me'), spendRows(os, t), tripBalances(os, t)];
    const small = trip(2);
    const large = trip(40);
    os.settings.set('x', 1); // Forget what was kept.
    const few = reads(work(small));
    expect(reads(work(large))).toBe(few);
    expect(few).toBeLessThan(15);
  });

  it('does not grow with the trip spends on the Spend screen', () => {
    const q = () => void spendQuery(os, { period: 'all', kind: 'all' }, new Date('2026-12-27T12:00:00'));
    const t = trip(2);
    const few = reads(q);
    for (let i = 0; i < 40; i++) spend(t.id, i);
    expect(reads(q)).toBe(few);
  });

  it('sees a spend as soon as it is added, changed or deleted', () => {
    const t = trip(1);
    expect(tripBills(os, t.id)).toHaveLength(1);
    const b = spend(t.id, 9);
    expect(tripBills(os, t.id)).toHaveLength(2);
    os.records.update(b.id, { title: 'Ramen' });
    expect(tripBills(os, t.id).map((x) => x.title)).toContain('Ramen');
    os.records.delete(b.id);
    expect(tripBills(os, t.id)).toHaveLength(1);
  });

  it('a setting saved with the same value refreshes nothing', () => {
    const seen = vi.fn();
    os.settings.set('finance.splitwise', { offline: true });
    bus.on('data.changed', seen);
    os.settings.set('finance.splitwise', { offline: true });
    expect(seen).not.toHaveBeenCalled();
    os.settings.set('finance.splitwise', { offline: false });
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('receipt photos waiting to be read', () => {
  it('are kept by trip, first taken first, until dropped', () => {
    const p = (uri: string, tripId = 't') => ({ tripId, uri, width: 10, height: 20 });
    keepReceipt(os, p('a'));
    keepReceipt(os, p('b'));
    keepReceipt(os, p('c', 'other'));
    expect(waitingReceipts(os, 't').map((r) => r.uri)).toEqual(['a', 'b']);
    dropReceipt(os, 'a');
    expect(waitingReceipts(os, 't').map((r) => r.uri)).toEqual(['b']);
  });
});
