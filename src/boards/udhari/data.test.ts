import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { crmModule } from '@modules/crm';
import { financeModule, makeBill, makePayment } from '@modules/finance';
import { balanceWith, recordPayment, undoSettle, type DebtData } from '@modules/finance/split';
import { groupBalances, groupRecords, onlyOnSplitwise, personRecords, udhariActivity, udhariGroups, udhariPeople } from './data';

/** Udhari's home (NR-Udhari-Home): who owes whom from shares and Bills, each group's net, what moved. */

let os: LifeOSContext;
let kalpak: string, yash: string, group: string;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule], registry: new Registry() });
  kalpak = os.records.create({ object: 'person', title: 'Kalpak Rao', data: {} }, 'user').id;
  yash = os.records.create({ object: 'person', title: 'Yash', data: {} }, 'user').id;
  group = os.records.create({ object: 'group', title: 'Japan trip', data: { name: 'Japan trip', kind: 'trip', memberIds: [kalpak] } }, 'user').id;
});
afterEach(() => os.db.close());
const debt = (personId: string, amount: number, date: string, direction: DebtData['direction'] = 'they_owe', reason = 'Turf at Wings') =>
  os.records.create<DebtData>({ object: 'debt', status: 'open', data: { personId, direction, amount, reason, date, kind: 'split' } });

describe('Udhari', () => {
  it('lists who owes you and whom you owe, with what for (the most money first) and how long the oldest share has been open', () => {
    debt(kalpak, 200, '2026-10-01');
    makeBill(os, 'Ramen', { amount: 1000, date: '2026-11-20', split: { payers: { me: 1000 }, method: 'equal', shares: { me: 1, [kalpak]: 1 } }, groupId: group });
    debt(yash, 450, '2026-11-14', 'i_owe');
    const p = udhariPeople(os, Date.parse('2026-11-27T12:00:00'));
    expect(p.owe).toMatchObject([{ personId: kalpak, amount: 700, tags: ['Ramen', 'Turf'], oldestDays: 57 }]);
    expect(p.owed).toMatchObject([{ personId: yash, amount: -450, oldestDays: null }]);
    expect(udhariGroups(os)).toMatchObject([{ id: group, title: 'Japan trip', net: 500 }]);
  });

  it('shows a game’s many shares as one line and a settle-up as a payment, newest first', () => {
    debt(kalpak, 200, '2026-11-14');
    debt(yash, 200, '2026-11-14');
    os.records.create<DebtData>({ object: 'debt', status: 'settled', data: { personId: kalpak, direction: 'i_owe', amount: 600, reason: 'Settled up', date: '2026-11-27', kind: 'payment' } });
    const a = udhariActivity(os);
    expect(a.map((r) => [r.title, Math.round(r.amount)])).toEqual([['Kalpak paid you', 600], ['Turf at Wings', 400]]);
    expect(a[1]!.sub).toBe('2 shares · 2 open');
  });
});

describe('a group’s page', () => {
  it('lists its expenses newest first with what each means for you, and each member’s balance with you in it', () => {
    makeBill(os, 'Ramen', { amount: 1000, date: '2026-11-20', split: { payers: { me: 1000 }, method: 'equal', shares: { me: 1, [kalpak]: 1 } }, groupId: group });
    makeBill(os, 'Taxi', { amount: 600, date: '2026-11-22', split: { payers: { [kalpak]: 600 }, method: 'equal', shares: { me: 1, [kalpak]: 1 } }, groupId: group });
    makeBill(os, 'Elsewhere', { amount: 400, date: '2026-11-23', split: { payers: { me: 400 }, method: 'equal', shares: { me: 1, [yash]: 1 } } });
    expect(groupRecords(os, group).map((r) => [r.title, r.amount, r.sub])).toEqual([['Taxi', -300, 'Kalpak paid ₹600 · your share ₹300'], ['Ramen', 500, 'you paid ₹1,000 · your share ₹500']]);
    expect(groupBalances(os, group)).toEqual([{ personId: kalpak, name: 'Kalpak Rao', amount: 200 }]);
  });

  it('shows a payment as money moving: + when it came to you, − when you paid', () => {
    makePayment(os, kalpak, 'me', 300, { date: '2026-11-24', groupId: group });
    makePayment(os, 'me', kalpak, 100, { date: '2026-11-25', groupId: group });
    expect(groupRecords(os, group).map((r) => [r.sub, r.amount])).toEqual([['you paid Kalpak back', -100], ['Kalpak paid you back', 300]]);
  });

  it('on a person’s page too, a payment from them is + and one to them is −', () => {
    makePayment(os, kalpak, 'me', 300, { date: '2026-11-24', groupId: group });
    makePayment(os, 'me', kalpak, 100, { date: '2026-11-25', groupId: group });
    expect(personRecords(os, kalpak).map((r) => r.amount)).toEqual([-100, 300]);
  });

  it('says whose it was when nothing is owed to or by you: yours, theirs, each their own', () => {
    makeBill(os, 'My visa', { amount: 4000, date: '2026-11-14', split: { payers: { me: 4000 }, method: 'equal', shares: { me: 1 } }, groupId: group });
    makeBill(os, 'His insurance', { amount: 2200, date: '2026-11-11', split: { payers: { [kalpak]: 2200 }, method: 'equal', shares: { [kalpak]: 1 } }, groupId: group });
    makeBill(os, 'eSIMs', { amount: 120, date: '2026-11-10', split: { payers: { me: 60, [kalpak]: 60 }, method: 'exact', shares: { me: 60, [kalpak]: 60 } }, groupId: group });
    expect(groupRecords(os, group).map((r) => [r.title, r.aside])).toEqual([['My visa', 'your own ₹4,000'], ['His insurance', 'Kalpak\'s own, not yours'], ['eSIMs', 'each their own ₹120']]);
  });
});

describe('Only on Splitwise', () => {
  it('leaves out what LifeOS has already: Bills, shares and payments it sent', () => {
    const list = [1, 2, 3, 4].map((id) => ({ id }));
    expect(onlyOnSplitwise(list, { bills: { b: { id: 1 } }, pushed: { d: 2 }, paidFor: { '3': ['d'] } })).toEqual([{ id: 4 }]);
  });
});

describe('Each their own', () => {
  it('an eSIM each, paid by each: counted for both, nobody owes anyone', () => {
    makeBill(os, 'eSIM', { amount: 120, currency: 'USD', rate: 85, date: '2026-12-06', split: { payers: { me: 60, [kalpak]: 60 }, method: 'exact', shares: { me: 60, [kalpak]: 60 } }, groupId: group });
    expect(udhariPeople(os).owe).toEqual([]);
    expect(udhariPeople(os).owed).toEqual([]);
    expect(balanceWith(os, kalpak)).toBe(0);
    // And his page says so on the row itself.
    expect(personRecords(os, kalpak).map((r) => [r.amount, r.aside])).toEqual([[0, 'each their own ₹10,200']]);
  });
});

describe('Settle up', () => {
  it('records all of what was paid: their shares oldest first, the rest a payment between you; Undo puts it back', () => {
    const a = debt(kalpak, 200, '2026-11-01');
    const b = debt(kalpak, 400, '2026-11-10');
    const r = recordPayment(os, kalpak, 'they_owe', 500, '2026-12-06');
    expect(os.records.get(a.id)!.status).toBe('settled');
    expect(os.records.get(b.id)!.status).toBe('open');
    expect(os.records.get<{ amount: number; kind: string }>(r.billId!)!.data).toMatchObject({ kind: 'payment', amount: 300 });
    expect(balanceWith(os, kalpak)).toBe(100);
    undoSettle(os, r);
    expect(balanceWith(os, kalpak)).toBe(600);
  });
});

describe('where it comes from', () => {
  it('splits a person’s amount by group (a trip, Football) and what is just between you, and heads their records the same way', () => {
    const football = os.records.create({ object: 'group', title: 'Football', data: { name: 'Football', memberIds: [kalpak] } }, 'user').id;
    os.records.create<DebtData>({ object: 'debt', status: 'open', data: { personId: kalpak, direction: 'they_owe', amount: 200, reason: 'Turf · Wings', date: '2026-11-01', kind: 'split', groupId: football } });
    makeBill(os, 'Ramen', { amount: 1000, date: '2026-11-20', split: { payers: { me: 1000 }, method: 'equal', shares: { me: 1, [kalpak]: 1 } }, groupId: group });
    debt(kalpak, 300, '2026-11-22', 'i_owe', 'Cab');
    const [k] = udhariPeople(os).owe;
    expect(k).toMatchObject({ amount: 400, by: [{ title: 'Japan trip', amount: 500 }, { title: 'Between you', amount: -300 }, { title: 'Football', amount: 200 }] });
    expect(personRecords(os, kalpak).map((r) => [r.title, r.group])).toEqual([['Cab', 'Between you'], ['Ramen', 'Japan trip'], ['Turf · Wings', 'Football']]);
  });
});

describe('Splitwise’s other currencies', () => {
  it('are kept apart when no trip gives a rate for them', async () => {
    const { setSwConfig } = await import('@modules/finance/splitwise');
    const { swTotals } = await import('./data');
    setSwConfig(os, { me: { id: 1, name: 'Me' }, friends: [{ id: 2, name: 'Parth', balance: 0, other: { JPY: 5326 } }, { id: 3, name: 'Kunal', balance: 30594 }] });
    expect(swTotals(os)).toEqual({ to: 30594, owe: 0, unrated: { JPY: 5326 } });
  });
});
