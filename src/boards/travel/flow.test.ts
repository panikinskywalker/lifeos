import { describe, expect, it } from 'vitest';
import { arrange, flowOf } from './flow';

describe('flowOf: what a trip Bill means for you', () => {
  const names = { me: 'You', a: 'Asha', b: 'Ben' };
  const spend = (payers: Record<string, number>, shares: Record<string, number>, amount: number) => ({ kind: 'spend' as const, amount, split: { payers, method: 'exact' as const, shares } });
  const payment = (from: string, to: string, amount: number) => ({ kind: 'payment' as const, amount, split: { payers: { [from]: amount }, method: 'exact' as const, shares: { [to]: amount } } });

  it('a payback to you is green and +, one you made is amber and −', () => {
    expect(flowOf(payment('a', 'me', 500), 'me', 500, names)).toMatchObject({ tone: 'in', amount: 500, tag: 'Paid back to you' });
    expect(flowOf(payment('me', 'a', 500), 'me', 500, names)).toMatchObject({ tone: 'out', amount: -500, tag: 'You paid back' });
    expect(flowOf(payment('a', 'b', 500), 'me', 500, names)).toMatchObject({ tone: 'none', amount: 0 });
  });

  it('a spend you split is what you lent; one paid for you is what you owe', () => {
    expect(flowOf(spend({ me: 900 }, { me: 300, a: 300, b: 300 }, 900), 'me', 900, names)).toMatchObject({ tone: 'lent', amount: 600 });
    expect(flowOf(spend({ a: 1000 }, { me: 1000 }, 1000), 'me', 1000, names)).toMatchObject({ tone: 'owe', amount: -1000 });
  });

  it('someone’s own spend says so, and each paying their own shows your part, not the total', () => {
    expect(flowOf(spend({ a: 2200 }, { a: 2200 }, 2200), 'me', 2200, names)).toMatchObject({ tone: 'none', line: 'Asha’s own, nothing for you' });
    expect(flowOf(spend({ me: 5000, a: 5000 }, { me: 5000, a: 5000 }, 10000), 'me', 10000, names)).toMatchObject({ tone: 'none', line: 'your own spend, ₹5,000' });
    // Still what you spent, so Settle up shows it (18 Dec); someone else's own carries nothing for you.
    expect(flowOf(spend({ me: 5000, a: 5000 }, { me: 5000, a: 5000 }, 10000), 'me', 10000, names).own).toBe(5000);
    expect(flowOf(spend({ a: 2200 }, { a: 2200 }, 2200), 'me', 2200, names).own).toBeUndefined();
  });
});

describe('arrange: Settle up sorted and filtered (19 Dec)', () => {
  const bill = (id: string, date: string, at: number, amount: number, payers: Record<string, number>, shares: Record<string, number>, category = 'food', kind: 'spend' | 'payment' = 'spend') => ({ id, createdAt: at, data: { kind, amount, date, category, split: { payers, method: 'exact' as const, shares } } });
  const list = [
    bill('ramen', '2026-12-19', 2, 3000, { a: 3000 }, { me: 1000, a: 2000 }),
    bill('taxi', '2026-12-18', 5, 800, { me: 800 }, { me: 400, b: 400 }, 'transport'),
    bill('cafe', '2026-12-19', 1, 600, { me: 600 }, { me: 600 }),
    bill('back', '2026-12-19', 3, 500, { b: 500 }, { me: 500 }, 'other', 'payment'),
  ];
  const ids = (x: typeof list) => x.map((b) => b.id);
  const inr = (b: (typeof list)[number]) => b.data.amount;
  it('newest and oldest by day, then when saved; by day newest day first; biggest by amount', () => {
    expect(ids(arrange(list, { sort: 'new' }, inr))).toEqual(['back', 'ramen', 'cafe', 'taxi']);
    expect(ids(arrange(list, { sort: 'old' }, inr))).toEqual(['taxi', 'cafe', 'ramen', 'back']);
    expect(ids(arrange(list, { sort: 'day' }, inr))).toEqual(['back', 'ramen', 'cafe', 'taxi']);
    expect(ids(arrange(list, { sort: 'big' }, inr))).toEqual(['ramen', 'taxi', 'cafe', 'back']);
  });
  it('a category keeps only spends in it; a person keeps what they paid or had a part in', () => {
    expect(ids(arrange(list, { sort: 'new', cat: 'transport' }, inr))).toEqual(['taxi']);
    expect(ids(arrange(list, { sort: 'new', person: 'b' }, inr))).toEqual(['back', 'taxi']);
    expect(ids(arrange(list, { sort: 'old', cat: 'food', person: 'a' }, inr))).toEqual(['ramen']);
  });
});
