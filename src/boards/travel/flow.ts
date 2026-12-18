/** What a trip Bill means for one person: plain words and a colour. Pure, so it is tested. */
import type { Party } from '@core/money/split';
import { owedOf } from '@core/money/split';
import type { BillData } from '@modules/finance';

/** Colours for money moving: to you, from you, owed, lent, nobody's business. */
export const FLOW = { in: '#5FD08A', out: '#FFB547', owe: '#FF6B7A', lent: '#A9C4FF', none: '#8E8E96' } as const;
export type FlowTone = keyof typeof FLOW;

/**
 * What one Bill means for `me`, in plain words: a payback to you (green),
 * one you made (amber), a spend you covered for others (lent, blue), one
 * someone covered for you (owe, coral), or someone's own (grey, nothing
 * moves for you). `amount` is signed in INR: + comes to you, - leaves you.
 */
export function flowOf(b: Pick<BillData, 'kind' | 'amount' | 'split'>, me: Party, inr: number, names: Record<string, string>, money: (n: number) => string = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`): { tone: FlowTone; amount: number; line: string; tag: string; /** Your share of a spend that is only yours, which moves nothing between you but is still what you spent. */ own?: number } {
  const n = (p: Party) => (p === 'me' ? 'You' : names[p] ?? 'Someone');
  const f = b.amount ? inr / b.amount : 0;
  const from = Object.keys(b.split.payers).find((p) => (b.split.payers[p] ?? 0) > 0) ?? 'me';
  if (b.kind === 'payment') {
    const to = Object.keys(b.split.shares).find((p) => (b.split.shares[p] ?? 0) > 0) ?? 'me';
    if (to === me) return { tone: 'in', amount: inr, line: `${n(from)} paid ${me === 'me' ? 'you' : n(me)} back`, tag: 'Paid back to you' };
    if (from === me) return { tone: 'out', amount: -inr, line: `${me === 'me' ? 'You' : n(me)} paid ${n(to)} back`, tag: 'You paid back' };
    return { tone: 'none', amount: 0, line: `${n(from)} paid ${n(to)} back`, tag: 'Not yours' };
  }
  const owed = owedOf(b.amount, b.split);
  const paid = (b.split.payers[me] ?? 0) * f;
  const share = (owed[me] ?? 0) * f;
  const others = Object.keys(owed).filter((p) => p !== me && (owed[p] ?? 0) > 0.005);
  const lent = paid - share;
  const you = me === 'me' ? 'you' : n(me);
  const your = me === 'me' ? 'your' : `${n(me)}’s`;
  const You = you[0]!.toUpperCase() + you.slice(1);
  if (lent > 0.5) return { tone: 'lent', amount: lent, line: share > 0.5 ? `${you} paid ${money(paid)}, ${your} share ${money(share)}` : `${you} paid it all for ${others.map((p) => (p === 'me' ? 'you' : n(p))).join(', ')}`, tag: `${You} lent` };
  if (lent < -0.5) return { tone: 'owe', amount: lent, line: paid > 0.5 ? `${you} paid ${money(paid)}, ${your} share ${money(share)}` : `${n(from)} paid, ${your} share ${money(share)}`, tag: me === 'me' ? 'You owe' : `${n(me)} owes` };
  if (share > 0.5) return { tone: 'none', amount: 0, own: share, line: `${your} own spend, ${money(share)}`, tag: me === 'me' ? 'Your own' : `${n(me)}’s own` };
  const whose = Object.keys(owed).filter((p) => (owed[p] ?? 0) > 0.005);
  return { tone: 'none', amount: 0, line: whose.length === 1 ? `${n(whose[0]!)}’s own, nothing for ${you}` : `${n(from)} paid, not ${your}`, tag: 'Not yours' };
}

/** How Settle up orders its list: newest or oldest first (by day, then when it was saved), grouped by day (newest day first), or biggest first. */
export type SpendSort = 'new' | 'old' | 'day' | 'big';

type Listed = { createdAt: number; data: Pick<BillData, 'kind' | 'amount' | 'split' | 'date' | 'category'> };

/** The list narrowed to a category and to spends a person paid or had a part in (paybacks they made or got), then sorted. */
export function arrange<T extends Listed>(bills: T[], o: { sort: SpendSort; cat?: string | null; person?: Party | null }, inr: (b: T) => number): T[] {
  const has = (b: T, p: Party) => (b.data.split.payers[p] ?? 0) > 0 || (owedOf(b.data.amount, b.data.split)[p] ?? 0) > 0.005;
  const out = bills.filter((b) => (!o.cat || (b.data.kind === 'spend' && (b.data.category ?? 'other') === o.cat)) && (!o.person || has(b, o.person)));
  const when = (a: T, b: T) => a.data.date.localeCompare(b.data.date) || a.createdAt - b.createdAt;
  return out.sort(o.sort === 'old' ? when : o.sort === 'big' ? (a, b) => inr(b) - inr(a) || when(b, a) : (a, b) => when(b, a));
}
