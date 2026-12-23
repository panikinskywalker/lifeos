import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { financeModule, guessBillCategory, makeBill, sortBillCategories, startCategory, type BillData } from '.';

/** A spend's category from its name (21 Dec): the Japan trip's own names, in English and Japanese. */
describe('a spend’s category from its name', () => {
  it('reads the shop or the thing', () => {
    const cases: Array<[string, string | null]> = [
      ['LAWSON breakfast', 'food'], ['FamilyMart 東京ソラマチ１F店', 'food'], ['セブン-イレブン 清澄白河駅南店', 'food'], ['CoCo壱番屋 新宿NSビル店', 'food'], ["McDonald's Family Restaurant", 'food'], ['Faltu Ramen', 'food'], ['Vending machine', 'food'],
      ['Trains 20 Sunday', 'transport'], ['Shinjuku to Kawaguchiko Bus', 'transport'],
      ['Nara Stay', 'stays'], ['Unique City Pop Retreat', 'stays'],
      ['Rushikesh Flight Ticket', 'flights'], ['Parth Flight ticket Vietnam Airlines', 'flights'],
      ['Gucci Rushikesh', 'shopping'], ['Airpods 2', 'shopping'], ['ドラッグセイムス 浅草雷門通り店', 'shopping'], ['BOOKOFF PLUS 新宿駅西口店', 'shopping'], ['Pokemon cards', 'shopping'],
      ['Togakushi Shrine tickets', 'fun'],
      ['Esim Ubigi', null], ['Ururun Kawaguchiko', null],
    ];
    for (const [title, cat] of cases) expect([title, guessBillCategory(title)]).toEqual([title, cat]);
  });
});

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [financeModule], registry: new Registry() });
});
afterEach(() => os.db.close());

describe('sorting every spend once', () => {
  it('sets what a name says and leaves the rest, and paybacks, alone', () => {
    const split = { payers: { me: 100 }, method: 'equal' as const, shares: { me: 1 } };
    const gucci = makeBill(os, 'Gucci Rushikesh', { amount: 100, date: '2026-12-21', category: 'food', split });
    const esim = makeBill(os, 'Esim Ubigi', { amount: 100, date: '2026-12-21', category: 'other', split });
    const pay = makeBill(os, 'Lawson payback', { kind: 'payment', amount: 100, date: '2026-12-21', split });
    expect(sortBillCategories(os)).toBe(1);
    expect(os.records.get<BillData>(gucci.id)!.data.category).toBe('shopping');
    expect(os.records.get<BillData>(esim.id)!.data.category).toBe('other');
    expect(os.records.get<BillData>(pay.id)!.data.category).toBeUndefined();
  });

  it('a new spend starts on what its name says; ones left on Food by default are put right (24 Dec)', () => {
    expect(['', 'Fuji Train', 'Coin locker', 'Mandir charms', 'Lawson', 'Zorp'].map(startCategory)).toEqual(['food', 'transport', 'other', 'shopping', 'food', 'other']);
    const mk = (title: string, category: string) => makeBill(os, title, { amount: 100, date: '2026-12-23', category, split: { payers: { me: 100 }, method: 'equal', shares: { me: 1 } } }).id;
    const [train, own] = [mk('Fuji Train', 'food'), mk('Museum shop', 'other')];
    expect(sortBillCategories(os, 'food')).toBe(1);
    expect([train, own].map((id) => os.records.get<BillData>(id!)!.data.category)).toEqual(['transport', 'other']);
  });
});
