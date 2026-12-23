import { z } from 'zod';
import type { ObjectDef, ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import { splitBill } from './billSplit';
import { balancesOf, owedOf, type Balances, type LedgerEntry, type Party, type SplitSpec } from '@core/money/split';

/**
 * Bill (MODEL.md layer 2, *Bill*, proposed 15 Nov): one spend shared in a
 * Group, or one person paying another back, exactly as Splitwise does it.
 * A Transaction stays your money as your bank tells it; a Bill is who paid and
 * who owes, whoever paid. Balances are derived from Bills, never stored.
 */

export interface BillData {
  kind: 'spend' | 'payment';
  /** link → Group, word `group`. */
  groupId?: string;
  /** link → Trip, word `trip`. */
  tripId?: string;
  amount: number;
  currency: string;
  /** The ₹ value, fixed when saved at that day's rate. */
  inr?: number;
  /** The rate used, ₹ for one of the currency. */
  rate?: number;
  date: string;
  category?: string;
  /** Who paid how much and how it splits. */
  split: SplitSpec;
  /** link → Event, word `paid_for`: a part payment toward a booking. */
  eventId?: string;
  /** link → Transaction, word `same_as`: the bank's record of what you paid. */
  transactionId?: string;
  receipt?: { uri: string; name?: string; mime?: string };
  /** How the one who paid paid (19 Dec, Rutvij: "everyone would get IC cards"): a label, and what takes a spend off your IC card's balance. */
  paidWith?: PaidWith;
  /** Which of your IC cards, when you have several (24 Dec); none means the first. */
  icCard?: string;
  /** Paid over time (19 Dec): each payment the one who paid made so far; none means paid in full. */
  instalments?: Array<{ date: string; amount: number }>;
  /** A payback toward this expense (19 Dec): Rushikesh paying back ₹500 of his ₹600 on the dinner. */
  forBill?: string;
  notes?: string;
  sourceKey?: string;
}

export type PaidWith = 'cash' | 'ic' | 'card' | 'forex';
export const PAID_WITH: Array<{ value: PaidWith; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'ic', label: 'IC card' },
  { value: 'card', label: 'Card' },
  { value: 'forex', label: 'Forex card' },
];

export const BILL_CATEGORIES = [
  { value: 'food', label: 'Food' },
  { value: 'transport', label: 'Transport' },
  { value: 'stays', label: 'Stay' },
  { value: 'fun', label: 'Fun' },
  { value: 'shopping', label: 'Shopping' },
  { value: 'flights', label: 'Flights' },
  { value: 'other', label: 'Other' },
];

/** A spend's category from its name (21 Dec): the shop or the thing, in English or Japanese; null when nothing in it says. */
const BILL_CATEGORY_WORDS: Array<[RegExp, string]> = [
  [/\b(lockers?|luggage)\b/i, 'other'],
  [/\bcharms?\b/i, 'shopping'],
  [/flight|airline|airways|\bindigo\b|air india/i, 'flights'],
  [/\b(stay|hotel|hostel|airbnb|retreat|ryokan|inn|agoda|lodge|guest ?house)\b|ホテル|旅館/i, 'stays'],
  [/\b(trains?|bus|taxi|cab|uber|metro|subway|shinkansen|jr|suica|pasmo|ferry|ropeway|rail)\b|電車|バス|タクシー/i, 'transport'],
  [/\b(lawson|family ?mart|7-?eleven|seven|mcdonald'?s|starbucks|coffee|caf[eé]|ramen|sushi|burrito|restaurant|breakfast|lunch|dinner|food|snacks?|vending|chocolates?|choco|biscuits?|biski|beer|drinks?|bar|izakaya|udon|soba|curry|pizza|burger|kfc|bakery|matcha|tea)\b|ローソン|ファミリーマート|セブン|ラーメン|食堂|壱番屋|カフェ/i, 'food'],
  [/\b(gucci|seiko|fossil|gloves|airpods|perfume|pokemon|bookoff|uniqlo|donki|don quijote|daiso|souvenirs?|shop|store|mall|clothes|shoes|watch|cards|jacket)\b|ドラッグ|キタムラ|ドン・キホーテ/i, 'shopping'],
  [/\b(tickets?|shrine|temple|museum|park|onsen|tour|entry|admission|teamlab|disney|karaoke|castle|observatory|skytree|show)\b|神社|寺/i, 'fun'],
];
export const guessBillCategory = (title: string): string | null => BILL_CATEGORY_WORDS.find(([re]) => re.test(title))?.[1] ?? null;

/** What a new spend is filed under until you pick: what its name says, else Other; Food only while it has no name. */
export const startCategory = (title: string): string => (title.trim() ? guessBillCategory(title) ?? 'other' : 'food');

/**
 * Every spend sorted by its name once (21 Dec, Rutvij: "set category for all
 * spends"): a name that says what it is sets the category; the rest keep theirs.
 * How many changed. With `from`, only the spends filed under that (24 Dec: Add
 * expense used to start on Food whatever the name said).
 */
export function sortBillCategories(os: LifeOSContext, from?: string): number {
  let n = 0;
  for (const b of os.records.query<BillData>('bill', {}, { limit: 5000 })) {
    if (b.data.kind !== 'spend') continue;
    const c = guessBillCategory(b.title);
    if (!c || c === b.data.category || (from && b.data.category !== from)) continue;
    os.records.update<BillData>(b.id, { data: { category: c } }, 'system');
    n++;
  }
  return n;
}

const party = z.string();
export const billType: ObjectDef<BillData> = {
  id: 'bill',
  module: 'finance',
  label: 'Bill',
  labelPlural: 'Bills',
  icon: 'receipt',
  schema: z.object({
    kind: z.enum(['spend', 'payment']).default('spend'),
    groupId: z.string().optional(),
    tripId: z.string().optional(),
    amount: z.coerce.number().nonnegative(),
    currency: z.string().default('INR'),
    inr: z.coerce.number().optional(),
    rate: z.coerce.number().optional(),
    date: z.string(),
    category: z.string().optional(),
    split: z.object({ payers: z.record(party, z.number()), method: z.enum(['equal', 'exact', 'percent', 'shares', 'adjust']), shares: z.record(party, z.number()) }),
    eventId: z.string().optional(),
    transactionId: z.string().optional(),
    receipt: z.object({ uri: z.string(), name: z.string().optional(), mime: z.string().optional() }).optional(),
    paidWith: z.enum(['cash', 'ic', 'card', 'forex']).optional(),
    icCard: z.string().optional(),
    instalments: z.array(z.object({ date: z.string(), amount: z.number() })).optional(),
    forBill: z.string().optional(),
    notes: z.string().optional(),
    sourceKey: z.string().optional(),
  }),
  fields: [
    { key: 'kind', label: 'Kind', type: 'select', required: true, default: 'spend', options: [{ value: 'spend', label: 'A spend' }, { value: 'payment', label: 'A payback' }] },
    { key: 'amount', label: 'Amount', type: 'money', required: true, summary: true },
    { key: 'currency', label: 'Currency', type: 'select', options: ['INR', 'JPY', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'THB'].map((c) => ({ value: c, label: c })) },
    { key: 'inr', label: '₹ value', type: 'money', description: 'Fixed when saved; change it to what the card charged' },
    { key: 'date', label: 'Date', type: 'date', required: true },
    { key: 'category', label: 'Category', type: 'select', options: BILL_CATEGORIES },
    { key: 'groupId', label: 'Group', type: 'link', linkTo: 'group', linkWord: 'group' },
    { key: 'tripId', label: 'Trip', type: 'link', linkTo: 'trip', linkWord: 'trip' },
    { key: 'eventId', label: 'Booking', type: 'link', linkTo: 'event', linkWord: 'paid_for' },
    { key: 'transactionId', label: 'Your payment', type: 'link', linkTo: 'transaction', linkWord: 'same_as' },
    { key: 'receipt', label: 'Receipt', type: 'file' },
    { key: 'paidWith', label: 'Paid with', type: 'select', options: PAID_WITH },
    { key: 'notes', label: 'Notes', type: 'longtext' },
  ],
  hidden: true,
  occurredAtField: 'date',
  computeSubtitle: (d) => `${d.currency === 'INR' ? '₹' : `${d.currency} `}${d.amount.toLocaleString('en-IN')}${d.kind === 'payment' ? ' · payback' : ''}`,
  searchText: (d) => [d.notes, d.category].filter(Boolean).join(' '),
};

/** The Bill's amount in ₹: its fixed value, else at the rate it carries, else as it is when it is ₹. */
export const billInr = (b: Pick<BillData, 'amount' | 'currency' | 'inr' | 'rate'>): number => b.inr ?? (b.currency === 'INR' ? b.amount : b.rate ? Math.round(b.amount * b.rate * 100) / 100 : 0);

/**
 * A Bill with its ₹ value filled in: its own, else at its own rate, else at its
 * trip's (23 Dec: a yen spend with no rate of its own counted at the trip's rate
 * on the trip, but as nothing in who owes whom and one to one in Spend).
 */
export function withInr<T extends Pick<BillData, 'amount' | 'currency' | 'inr' | 'rate' | 'tripId'>>(os: LifeOSContext, b: T): T {
  if (b.inr != null) return b;
  const trip = !b.rate && b.currency !== 'INR' && b.tripId ? os.records.get<{ localCurrency?: string; fxRate?: number; rates?: Record<string, number> }>(b.tripId)?.data : undefined;
  const rate = b.rate ?? (trip && (b.currency === trip.localCurrency && trip.fxRate ? trip.fxRate : trip.rates?.[b.currency]));
  return { ...b, inr: billInr({ ...b, rate }) };
}

export const entryOf = (b: ObjectRecord<BillData>): LedgerEntry => ({ amount: b.data.amount, inr: billInr(b.data), spec: b.data.split, payment: b.data.kind === 'payment' });

/** Each party's share of a Bill, in its currency. */
export const sharesOf = (b: Pick<BillData, 'amount' | 'split'>) => owedOf(b.amount, b.split);

export function billsOf(os: LifeOSContext, where: { tripId?: string; groupId?: string } = {}): ObjectRecord<BillData>[] {
  if (!os.registry.objects.has('bill')) return [];
  const and = [where.tripId ? { field: 'data.tripId', op: 'eq' as const, value: where.tripId } : null, where.groupId ? { field: 'data.groupId', op: 'eq' as const, value: where.groupId } : null].filter((x): x is NonNullable<typeof x> => !!x);
  return os.records.query<BillData>('bill', and.length ? { filter: { and }, sort: [{ field: 'data.date', dir: 'desc' }] } : { sort: [{ field: 'data.date', dir: 'desc' }] }, { limit: 5000 }).filter((b) => !b.archived).map((b) => (b.data.inr == null ? { ...b, data: withInr(os, b.data) } : b));
}

/** Everyone's balances over these Bills (a Group's, or a trip's), with the Group's Simplify debts. */
export function billBalances(bills: ObjectRecord<BillData>[], opts: { simplify?: boolean; parties?: Party[] } = {}): Balances {
  return balancesOf(bills.map(entryOf), opts);
}

/** + they owe you, - you owe them, from every Bill you are both in (optionally one Group's). */
export function billBalanceWith(os: LifeOSContext, personId: string, groupId?: string): number {
  const debts = billBalances(billsOf(os, groupId ? { groupId } : {})).debts;
  return Math.round(debts.reduce((a, d) => a + (d.from === personId && d.to === 'me' ? d.amount : d.to === personId && d.from === 'me' ? -d.amount : 0), 0) * 100) / 100;
}

export interface BillInput {
  kind?: BillData['kind'];
  amount: number;
  currency?: string;
  rate?: number;
  inr?: number;
  date: string;
  category?: string;
  split: SplitSpec;
  tripId?: string;
  groupId?: string;
  eventId?: string;
  notes?: string;
  receipt?: BillData['receipt'];
  paidWith?: PaidWith;
  icCard?: string;
  sourceKey?: string;
  forBill?: string;
}

/** A new Bill; its ₹ value is fixed now. */
export function makeBill(os: LifeOSContext, title: string, input: BillInput, actor: 'user' | 'assistant' = 'user'): ObjectRecord<BillData> {
  const currency = input.currency ?? 'INR';
  const data: BillData = { kind: input.kind ?? 'spend', amount: input.amount, currency, date: input.date, split: input.split, ...(input.rate ? { rate: input.rate } : {}), inr: input.inr ?? billInr({ amount: input.amount, currency, rate: input.rate }), ...(input.category ? { category: input.category } : {}), ...(input.tripId ? { tripId: input.tripId } : {}), ...(input.groupId ? { groupId: input.groupId } : {}), ...(input.eventId ? { eventId: input.eventId } : {}), ...(input.notes ? { notes: input.notes } : {}), ...(input.receipt ? { receipt: input.receipt } : {}), ...(input.paidWith ? { paidWith: input.paidWith } : {}), ...(input.icCard ? { icCard: input.icCard } : {}), ...(input.sourceKey ? { sourceKey: input.sourceKey } : {}), ...(input.forBill ? { forBill: input.forBill } : {}) };
  return os.records.create<BillData>({ object: 'bill', title: title.trim(), data }, actor);
}

/** A payback from one party to another, in ₹ unless said. */
export function makePayment(os: LifeOSContext, from: Party, to: Party, amount: number, opts: { date: string; tripId?: string; groupId?: string; name?: (p: Party) => string; currency?: string; rate?: number; notes?: string; forBill?: string }): ObjectRecord<BillData> {
  const name = opts.name ?? ((p: Party) => (p === 'me' ? 'You' : os.records.get(p)?.title ?? 'Someone'));
  return makeBill(os, `${name(from)} paid ${name(to)}`, { kind: 'payment', amount, currency: opts.currency ?? 'INR', rate: opts.rate, date: opts.date, split: { payers: { [from]: amount }, method: 'exact', shares: { [to]: amount } }, tripId: opts.tripId, groupId: opts.groupId, notes: opts.notes, forBill: opts.forBill });
}

/* ------------------------------------------------------------------ */
/* A receipt photo (the trip template, R7g slice 4)                     */
/* ------------------------------------------------------------------ */

export interface ReceiptItem {
  /** As printed (often Japanese). */
  name: string;
  /** In English, when it was not. */
  en?: string;
  price: number;
  qty: number;
}
export interface ReceiptRead {
  shop?: string;
  /** What kind of spend it is, from what was bought (24 Dec): suggested, yours to change. */
  category?: string;
  /** The day printed on it. */
  date?: string;
  /** How it was paid, as printed (24 Dec); an IC card's last 4 digits and what it had left. */
  paidWith?: 'cash' | 'ic' | 'card';
  icLast4?: string;
  icBalance?: number;
  currency: string;
  total: number;
  items: ReceiptItem[];
}

/** What Claude is asked about a receipt you photographed on purpose: its lines, each with a price. */
export function receiptQuestion(people: string[]): { module: string; moduleName: string; why: string; what: string; system: string; prompt: string; record: Record<string, string[]>; schema: Record<string, unknown>; maxTokens: number } {
  return {
    module: 'finance',
    moduleName: 'Money',
    why: 'you pressed Split a receipt photo',
    what: 'a photo of a receipt',
    system:
      'You read receipts for LifeOS, a personal app. Return every line item with its price as printed (the line total, a number), its quantity (1 when not printed), the name as printed, and an English name when it is not English (else ""); the shop name ("" when unreadable); the currency as an ISO code (JPY for yen); the total: the final amount to pay as printed (合計 on a Japanese receipt), with tax and any service charge; and the category of the whole receipt, from what was bought and then the shop: food (meals, drinks, snacks, groceries), transport (trains, buses, taxis, fuel, IC card), stays (hotels), fun (entry tickets, sights, activities), shopping (clothes, gifts, cosmetics, medicine, electronics, goods), flights, or other when none fits. A mixed receipt takes the category most of the money went on. Also the date printed, as YYYY-MM-DD (令和8年 is 2026; "" when unreadable), and how it was paid: ic for a transport IC card (交通系IC, 交通系電子マネー, Suica, PASMO, ICOCA), card for credit or debit (クレジット, VISA, Mastercard), cash (現金, お預り with お釣り), unknown for anything else (PayPay, iD, QUICPay, nanaco, WAON) or when not printed. For an IC card only: icLast4, the last 4 characters of its printed number ("" when not printed or hidden), and icBalance, what is left on it after paying (残高, 残額; -1 when not printed). Leave out tax, service, subtotal, discount, change and payment lines from the items. Receipts may be in Japanese or any language. Plain British English, no em dashes.',
    prompt: 'Read this receipt into its items.',
    record: { people },
    schema: RECEIPT_SCHEMA,
    maxTokens: 4000,
  };
}

/** The receipt's answer, as Claude's structured output takes it: every object closed, every field required. */
export const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['shop', 'category', 'date', 'paidWith', 'icLast4', 'icBalance', 'currency', 'total', 'items'],
  properties: {
    shop: { type: 'string' },
    category: { type: 'string', enum: BILL_CATEGORIES.map((c) => c.value) },
    date: { type: 'string' },
    paidWith: { type: 'string', enum: ['cash', 'ic', 'card', 'unknown'] },
    icLast4: { type: 'string' },
    icBalance: { type: 'number' },
    currency: { type: 'string' },
    total: { type: 'number' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'en', 'price', 'qty'],
        properties: { name: { type: 'string' }, en: { type: 'string' }, price: { type: 'number' }, qty: { type: 'number' } },
      },
    },
  },
} as const;

/** Claude's answer as a receipt, or null when it is not one. */
export function parseReceipt(answer: unknown): ReceiptRead | null {
  const a = answer as Partial<ReceiptRead> | null;
  if (!a || !Array.isArray(a.items)) return null;
  const items = a.items.filter((i) => i && typeof i.name === 'string' && Number(i.price) > 0).map((i) => ({ name: i.name, en: typeof i.en === 'string' && i.en.trim() && i.en !== i.name ? i.en : undefined, price: Number(i.price), qty: Number(i.qty) > 0 ? Number(i.qty) : 1 }));
  if (!items.length) return null;
  const paidWith = (['cash', 'ic', 'card'] as const).find((x) => x === a.paidWith);
  const ic = paidWith === 'ic' ? { icLast4: /^\d{4}$/.test(a.icLast4 ?? '') ? a.icLast4 : undefined, icBalance: typeof a.icBalance === 'number' && a.icBalance >= 0 ? a.icBalance : undefined } : {};
  const date = typeof a.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.date) && !Number.isNaN(Date.parse(a.date)) ? a.date : undefined;
  return { date, paidWith, ...ic, shop: typeof a.shop === 'string' && a.shop.trim() ? a.shop : undefined, category: BILL_CATEGORIES.find((c) => c.value === a.category)?.value, currency: typeof a.currency === 'string' ? a.currency.toUpperCase() : 'JPY', total: Number(a.total) > 0 ? Number(a.total) : items.reduce((s, i) => s + i.price, 0), items };
}

/** Each party's exact share from who had each line (a line nobody tapped is shared by all). */
export function receiptShares(items: ReceiptItem[], who: string[][], everyone: string[], total = items.reduce((s, i) => s + i.price, 0)): Record<string, number> {
  // Tax, service and discounts (the printed total less the items) go in proportion to what each had, as Money's bill split does.
  const lines = items.map((it) => ({ name: it.name, qty: it.qty, total: it.price }));
  const portions = items.map((_, i) => (who[i]?.length ? Object.fromEntries(who[i]!.map((p) => [p, 1])) : undefined));
  return Object.fromEntries(splitBill(lines, portions, everyone, total).map((s) => [s.party, s.amount]));
}
