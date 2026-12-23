import type { LifeOSContext } from '@core/registry/context';
import type { ObjectRecord } from '@core/domain/types';
import { owedOf } from '@core/money/split';
import { bus } from '@core/events/bus';
import { billInr, billsOf, guessBillCategory, type BillData } from './bills';
import { applyPayment, type DebtData } from './split';

/**
 * Splitwise, kept in step (docs/MODEL.md, Splitwise and settling up). You sign
 * in on Splitwise's own page inside LifeOS; the session lives in the phone's
 * cookie store, which `fetch` shares, so calls go to Splitwise's API as the
 * website makes them (a CSRF token read from the page for writes). Only
 * linked people sync: a new Debt or Bill with them becomes a Splitwise expense
 * (in the mapped Splitwise group, else between you), one deleted here is
 * deleted there, a settle-up or a payment from them here is a payment there,
 * and a payment recorded there settles what is open here.
 */

export const SPLITWISE = 'https://secure.splitwise.com/';
const KEY = 'finance.splitwise';

export interface SwFriend {
  id: number;
  first_name: string;
  last_name?: string | null;
  email?: string | null;
  balance?: Array<{ currency_code: string; amount: string }>;
}
export interface SwGroup {
  id: number;
  name: string;
  /** Splitwise's members (get_groups), so a trip's people can be added to its group. */
  members?: Array<{ id: number; balance?: Array<{ currency_code: string; amount: string }> }>;
}
interface SwShare {
  user_id: number;
  paid_share: string;
  owed_share: string;
}
export interface SwExpense {
  id: number;
  payment: boolean;
  cost: string;
  currency_code: string;
  description: string;
  date: string;
  deleted_at?: string | null;
  group_id?: number | null;
  updated_at?: string;
  created_at?: string;
  users: SwShare[];
}

export interface SwConfig {
  /** Who you are on Splitwise, once signed in. */
  me?: { id: number; name: string };
  /** Splitwise said the session is gone: shares wait until you sign in again. */
  signedOut?: boolean;
  /** The last sync could not reach Splitwise (no internet): everything waits and goes once you are back online. */
  offline?: boolean;
  /** Person → their Splitwise friend, and when you linked them (only Debts made after go there). */
  people: Record<string, { sw: number; name: string; at: number }>;
  /** A LifeOS group (Turf Saturdays, a trip) → the Splitwise group its shares go to. */
  groups: Record<string, number>;
  /** New shares for linked people go to Splitwise on their own. */
  auto: boolean;
  /** Your Splitwise friends and groups, as of the last sync, for the link list. */
  friends: Array<{ id: number; name: string; email?: string; /** What Splitwise says they owe you in rupees (minus: you owe them), linked or not. */ balance?: number; /** The same in other currencies Splitwise keeps apart (a trip's yen). */ other?: Record<string, number> }>;
  swGroups: SwGroup[];
  /** Groups you chose to keep off Splitwise ("just between you"): no group is made there for them. */
  noGroup?: string[];
  /** A trip's group → its people who could not be added on Splitwise (not a friend there, and no email to invite them). */
  waiting?: Record<string, string[]>;
  /** Person → what Splitwise says they owe you in rupees (minus: you owe them). */
  balances: Record<string, number>;
  /** Debt → the Splitwise expense made for it. */
  pushed: Record<string, number>;
  /** Debt → the amount that went to Splitwise, so its payment is that amount (a Turf share's amount drops as part payments come). */
  amounts?: Record<string, number>;
  /** Settled Debts whose payment is on Splitwise (or came from it). */
  sent: string[];
  /** Expenses LifeOS made, so a sync never reads its own payments back. */
  ours: number[];
  /** Bill → the Splitwise expense it is kept in step with, and what it looked like when sent (a trip's or a group's Bills, in a group mapped to a Splitwise group). */
  bills?: Record<string, { id: number; sig: string; /** One of several Bills here that are one expense there (the visa fees, as one Visa): it stays as it is on both sides. */ part?: boolean; /** Its category and photo as last sent (billLook): a change is set on the same expense there. */ look?: string }>;
  /** What Splitwise refused (a Bill or share by its id, a payment, a group): kept with its reason, not tried again until it changes or you tap Try again. */
  failed?: Record<string, { what: string; error: string; sig: string; at: number }>;
  /** Mapped groups whose Splitwise expenses were already matched once (so the first sync never doubles what both have). */
  billGroupsSeen?: string[];
  /** When a mapped group's Splitwise expenses were last read. */
  billsReadAt?: number;
  /** Once (27 Nov): copies LifeOS made twice, when two syncs ran at once, were deleted on Splitwise. */
  dupesCleaned?: boolean;
  /** Mapped groups whose Bills and Splitwise twins were paired again once (27 Nov), or paired that way from their first sync. */
  pairedV1?: string[];
  /** Mapped groups read whole once more, so payments read before they were linked came in (27 Nov). */
  preLinkV1?: string[];
  /** Payments noted here for what is owed only on Splitwise (+ they paid you), sent at the next sync. */
  toSend?: Array<{ debtId: string; personId: string; amount: number }>;
  /** Each payment sent there, by its Splitwise id: the shares it paid (settled here), or the noted payment it was. Undone here, it goes there. */
  paidFor?: Record<string, string[]>;
  lastSync?: number;
  /** What went to Splitwise and you have not been told yet, by name (24 Dec): said once, when the app is open. */
  news?: string[];
  /** The Bill whose sending the signal cut off: Splitwise may have it, so the next sync looks there before sending it again. */
  unsure?: string;
}

const EMPTY: SwConfig = { people: {}, groups: {}, auto: true, friends: [], swGroups: [], balances: {}, pushed: {}, sent: [], ours: [] };

export function swConfig(os: LifeOSContext): SwConfig {
  return { ...EMPTY, ...os.settings.get<Partial<SwConfig>>(KEY, {}) };
}
export function setSwConfig(os: LifeOSContext, patch: Partial<SwConfig>): SwConfig {
  const next = { ...swConfig(os), ...patch };
  os.settings.set(KEY, next);
  return next;
}
/** Sign out: what LifeOS knows of Splitwise goes; the links to people stay, for next time. */
export function forgetSplitwise(os: LifeOSContext): void {
  const c = swConfig(os);
  os.settings.set(KEY, { ...EMPTY, people: c.people, groups: c.groups, auto: c.auto, pushed: c.pushed, sent: c.sent, ours: c.ours, bills: c.bills, billGroupsSeen: c.billGroupsSeen, toSend: c.toSend, failed: c.failed, noGroup: c.noGroup, paidFor: c.paidFor });
}

export class SplitwiseError extends Error {
  constructor(message: string, readonly signedOut = false, readonly offline = false) {
    super(message);
  }
}

const enc = (o: Record<string, string | number | boolean | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');

/**
 * How a photo's bytes are read for a multipart form: Expo's fetch takes a part
 * with a name, a type and bytes() (21 Dec: a React Native { uri } part was
 * refused, "Unsupported FormDataPart implementation", so no photo ever went).
 * The app shell sets it; without one (tests, web) the { uri } part is sent.
 */
let readBytes: ((uri: string) => Promise<Uint8Array>) | null = null;
export const setSwFileReader = (fn: (uri: string) => Promise<Uint8Array>) => {
  readBytes = fn;
};

/** A file sent with an expense: its receipt photo, on the phone. */
export interface SwFile {
  uri: string;
  name: string;
  mime: string;
}

/** A Bill from Split a receipt: its lines go as the expense's note, with your name for "You" (friends read it there). */
export function receiptNote(b: ObjectRecord<BillData>, myName?: string): { details?: string } {
  if (!b.data.receipt || !b.data.notes) return {};
  const me = myName?.split(' ')[0] || 'Me';
  return { details: b.data.notes.replace(/\bYou\b/g, me).slice(0, 2000) };
}

/** Splitwise's categories (get_categories): a parent and its subcategories; an expense takes a subcategory. */
export interface SwCategory {
  id: number;
  name: string;
  subcategories?: Array<{ id: number; name: string }>;
}
/** A spend's category in Splitwise's words: [parent, subcategory]. */
const SW_CATEGORY: Record<string, [string, string]> = { food: ['Food and drink', 'Dining out'], transport: ['Transportation', 'Bus/train'], stays: ['Transportation', 'Hotel'], flights: ['Transportation', 'Plane'], fun: ['Entertainment', 'Other'], shopping: ['Life', 'Other'], other: ['Uncategorized', 'General'] };
/** Our categories → Splitwise subcategory ids, by name; one Splitwise does not have is left out (the expense goes without). */
export function swCategoryIds(list: SwCategory[]): Record<string, number> {
  const low = (x: string) => x.trim().toLowerCase();
  const out: Record<string, number> = {};
  for (const [ours, [parent, sub]] of Object.entries(SW_CATEGORY)) {
    const inParent = list.find((p) => low(p.name) === low(parent))?.subcategories?.find((x) => low(x.name) === low(sub));
    const anywhere = sub === 'Other' ? undefined : list.flatMap((p) => p.subcategories ?? []).find((x) => low(x.name) === low(sub));
    const id = (inParent ?? anywhere)?.id;
    if (id) out[ours] = id;
  }
  return out;
}

const receiptFileName = (b: ObjectRecord<BillData>) => `${b.title.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'receipt'}.${b.data.receipt?.mime === 'image/png' ? 'png' : 'jpg'}`;

/** Splitwise's API with the signed-in session, as its website calls it. */
export class SplitwiseClient {
  private csrf: string | null = null;
  // Called unbound, a browser's fetch throws "Illegal invocation": wrap it.
  constructor(private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init)) {}

  /** A request that never got an answer (no internet, no signal) is offline, not a refusal: the sync stops and tries again later. */
  private async go(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, init);
    } catch {
      throw new SplitwiseError('You are offline', false, true);
    }
  }

  /** The page's CSRF token, which Splitwise wants on every write made with a session. */
  private async token(): Promise<string> {
    if (this.csrf) return this.csrf;
    const r = await this.go(SPLITWISE, { headers: { Accept: 'text/html' } });
    const html = await r.text();
    const m = /name=["']csrf-token["'][^>]*content=["']([^"']+)["']/.exec(html) ?? /content=["']([^"']+)["'][^>]*name=["']csrf-token["']/.exec(html);
    if (!m) throw new SplitwiseError('Splitwise signed you out', true);
    this.csrf = m[1]!.replace(/&#x2F;/g, '/').replace(/&amp;/g, '&');
    return this.csrf;
  }

  async api<T>(path: string, params: Record<string, string | number | boolean | undefined> = {}, post = false, retried = false, file?: SwFile): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', Referer: SPLITWISE };
    let url = `${SPLITWISE}api/v3.0/${path}`;
    let body: string | FormData | undefined;
    if (post) {
      headers['X-CSRF-Token'] = await this.token();
      headers.Origin = 'https://secure.splitwise.com';
      if (file) {
        // A receipt photo goes as a file in a multipart form; fetch sets its Content-Type with the boundary.
        const form = new FormData();
        for (const [k, v] of Object.entries(params)) if (v !== undefined) form.append(k, String(v));
        const bytes = readBytes ? await readBytes(file.uri) : null;
        form.append('receipt', (bytes ? { name: file.name, type: file.mime, bytes: async () => bytes } : { uri: file.uri, name: file.name, type: file.mime }) as unknown as Blob);
        body = form;
      } else {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        body = enc(params);
      }
    } else if (Object.keys(params).length) url += `?${enc(params)}`;
    const r = await this.go(url, { method: post ? 'POST' : 'GET', headers, body });
    // A stale token: read it again once.
    if (post && !retried && (r.status === 403 || r.status === 422)) {
      this.csrf = null;
      return this.api<T>(path, params, post, true, file);
    }
    if (r.status === 401 || r.status === 403) throw new SplitwiseError('Splitwise signed you out', true);
    const text = await r.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      // A sign-in page instead of JSON: the session is gone.
      throw new SplitwiseError('Splitwise signed you out', true);
    }
    const errors = (json as { errors?: Record<string, unknown> | unknown[] }).errors;
    const list = Array.isArray(errors) ? errors : errors ? Object.values(errors).flat() : [];
    if (list.length) throw new SplitwiseError(`Splitwise: ${list.join(', ').slice(0, 200)}`);
    return json as T;
  }

  me() {
    return this.api<{ user: { id: number; first_name: string; last_name?: string | null } }>('get_current_user').then((r) => r.user);
  }
  friends() {
    return this.api<{ friends: SwFriend[] }>('get_friends').then((r) => r.friends ?? []);
  }
  groups() {
    return this.api<{ groups: SwGroup[] }>('get_groups').then((r) => (r.groups ?? []).filter((g) => g.id));
  }
  expenses(updatedAfter?: number) {
    return this.api<{ expenses: SwExpense[] }>('get_expenses', { limit: 200, updated_after: updatedAfter ? new Date(updatedAfter).toISOString() : undefined }).then((r) => r.expenses ?? []);
  }
  /** Expenses outside any group, dated after a day (for clearing copies LifeOS made twice). */
  looseExpenses(datedAfter: string) {
    return this.api<{ expenses: SwExpense[] }>('get_expenses', { dated_after: datedAfter, limit: 0 }).then((r) => (r.expenses ?? []).filter((e) => !e.group_id && !e.deleted_at));
  }
  /** Everything with one friend, newest first (Udhari shows it on their row). */
  friendExpenses(friendId: number) {
    return this.api<{ expenses: SwExpense[] }>('get_expenses', { friend_id: friendId, limit: 60 }).then((r) => (r.expenses ?? []).filter((e) => !e.deleted_at));
  }
  groupExpenses(groupId: number, updatedAfter?: number) {
    return this.api<{ expenses: SwExpense[] }>('get_expenses', { group_id: groupId, limit: 0, updated_after: updatedAfter ? new Date(updatedAfter).toISOString() : undefined }).then((r) => r.expenses ?? []);
  }
  async createExpense(p: Record<string, string | number | boolean | undefined>, receipt?: SwFile): Promise<number> {
    const r = await this.api<{ expenses: Array<{ id: number }> }>('create_expense', p, true, false, receipt);
    const id = r.expenses?.[0]?.id;
    if (!id) throw new SplitwiseError('Splitwise did not make the expense');
    return id;
  }
  /** An expense's fields changed in place (its category, its photo); the shares are left as they are. */
  async updateExpense(id: number, p: Record<string, string | number | boolean | undefined>, receipt?: SwFile): Promise<void> {
    await this.api(`update_expense/${id}`, p, true, false, receipt);
  }
  categories() {
    return this.api<{ categories: SwCategory[] }>('get_categories').then((r) => r.categories ?? []);
  }
  deleteExpense(id: number) {
    return this.api(`delete_expense/${id}`, {}, true);
  }
  /** A new Splitwise group (a trip), with these friends in it besides you. */
  async createGroup(name: string, userIds: number[]): Promise<number> {
    const users: Record<string, number> = {};
    userIds.forEach((id, i) => (users[`users__${i}__user_id`] = id));
    const r = await this.api<{ group?: { id: number } }>('create_group', { name: name.slice(0, 100), group_type: 'trip', ...users }, true);
    if (!r.group?.id) throw new SplitwiseError('Splitwise did not make the group');
    return r.group.id;
  }
  /** Someone into a group: a friend by id, or anyone by name and email (Splitwise invites them). Their Splitwise id. */
  async addToGroup(groupId: number, who: { user_id: number } | { first_name: string; last_name?: string; email: string }): Promise<number | undefined> {
    const r = await this.api<{ success?: boolean; user?: { id: number } }>('add_user_to_group', { group_id: groupId, ...who }, true);
    if (r.success === false) throw new SplitwiseError('Splitwise did not add them to the group');
    return r.user?.id ?? ('user_id' in who ? who.user_id : undefined);
  }
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
export const friendName = (f: { first_name: string; last_name?: string | null }) => [f.first_name, f.last_name].filter(Boolean).join(' ').trim();

/** The Person a Splitwise friend most likely is: the same full name, else the only one with that first name. */
export function suggestPerson(people: Array<{ id: string; title: string }>, name: string): string | null {
  const full = norm(name);
  const exact = people.filter((p) => norm(p.title) === full);
  if (exact.length === 1) return exact[0]!.id;
  const first = full.split(' ')[0];
  if (!first) return null;
  const firsts = people.filter((p) => norm(p.title).split(' ')[0] === first);
  return firsts.length === 1 ? firsts[0]!.id : null;
}

export function linkPerson(os: LifeOSContext, personId: string, friend: { id: number; name: string }, now = Date.now()): void {
  const c = swConfig(os);
  setSwConfig(os, { people: { ...c.people, [personId]: { sw: friend.id, name: friend.name, at: now } } });
}
export function unlinkPerson(os: LifeOSContext, personId: string): void {
  const people = { ...swConfig(os).people };
  delete people[personId];
  setSwConfig(os, { people });
}
export function personFor(os: LifeOSContext, swId: number): string | null {
  return Object.entries(swConfig(os).people).find(([, v]) => v.sw === swId)?.[0] ?? null;
}

const money = (n: number) => n.toFixed(2);
const inr = (b?: SwFriend['balance']) => (b ?? []).filter((x) => x.currency_code === 'INR').reduce((n, x) => n + Number(x.amount), 0);
/** A friend as the link list keeps them: rupees, and each other currency apart. */
const friendRow = (f: SwFriend): SwConfig['friends'][number] => {
  const other = Object.fromEntries((f.balance ?? []).filter((x) => x.currency_code !== 'INR' && Math.abs(Number(x.amount)) >= 0.01).map((x) => [x.currency_code, Math.round(Number(x.amount) * 100) / 100]));
  return { id: f.id, name: friendName(f), email: f.email ?? undefined, balance: Math.round(inr(f.balance) * 100) / 100, ...(Object.keys(other).length ? { other } : {}) };
};

/**
 * A payment read before its group was linked (then it only settled old-style
 * shares) settled something here if one of that person's shares was settled
 * in the days after it was made.
 */
function settledBack(os: LifeOSContext, e: SwExpense, meId: number): boolean {
  const other = e.users.find((u) => u.user_id !== meId);
  const personId = other ? personFor(os, other.user_id) : null;
  if (!personId) return true;
  const from = Date.parse(e.created_at ?? e.date);
  return os.records
    .query<DebtData>('debt', { filter: { and: [{ field: 'data.personId', op: 'eq', value: personId }, { field: 'status', op: 'eq', value: 'settled' }] } }, { limit: 500 })
    .some((d) => d.data.kind !== 'payment' && d.updatedAt >= from && d.updatedAt <= from + 8 * 86_400_000 && !os.links.forEntity(d.id).some((l) => l.other.object === 'appearance'));
}

const signed = (d: DebtData) => (d.direction === 'they_owe' ? d.amount : -d.amount);

/** One share in Splitwise's shape: who paid the whole of it, who owes it. */
function shareParams(me: number, friend: number, amount: number, theyOwe: boolean): Record<string, string> {
  const [payer, ower] = theyOwe ? [me, friend] : [friend, me];
  return { users__0__user_id: String(payer), users__0__paid_share: money(amount), users__0__owed_share: '0.00', users__1__user_id: String(ower), users__1__paid_share: '0.00', users__1__owed_share: money(amount) };
}

/* ------------------------------------------------------------------ */
/* A trip's (or any group's) Bills, in a group mapped to Splitwise     */
/* ------------------------------------------------------------------ */

const r2 = (n: number) => Math.round(n * 100) / 100;
/** What a Bill looks like to Splitwise: when it changes, the expense is made again. */
export const billSig = (b: ObjectRecord<BillData>) => JSON.stringify([b.title, b.data.kind, r2(b.data.amount), b.data.currency, b.data.date, b.data.split]);
/** A Bill's category and photo: when only these change, the expense there is changed in place (21 Dec), not made again. */
export const billLook = (b: ObjectRecord<BillData>) => JSON.stringify([b.data.kind === 'payment' ? null : (b.data.category ?? 'other'), b.data.receipt?.uri ?? null]);

/** Whether a Bill's category or photo is to be set on its expense there: not on a friend's own entry, nor on a payback with no photo (it has neither). */
const lookDue = (there: { part?: boolean; look?: string }, b: ObjectRecord<BillData>) => !there.part && !b.data.sourceKey?.startsWith('splitwise:') && there.look !== billLook(b) && (b.data.kind !== 'payment' || !!b.data.receipt || !!there.look);

/** A Bill's people in Splitwise's shape (each one's paid and owed share, to the paisa), or null when someone in it is not linked. */
export function billUsers(b: ObjectRecord<BillData>, meId: number, people: SwConfig['people']): Record<string, string> | null {
  const amount = r2(b.data.amount);
  const owed = owedOf(amount, b.data.split);
  const paid = b.data.split.payers;
  const parties = [...new Set([...Object.keys(paid), ...Object.keys(owed)])];
  const rows: Array<{ id: number; paid: number; owed: number }> = [];
  for (const p of parties) {
    const id = p === 'me' ? meId : people[p]?.sw;
    if (!id) return null;
    rows.push({ id, paid: r2(paid[p] ?? 0), owed: r2(owed[p] ?? 0) });
  }
  for (const k of ['paid', 'owed'] as const) {
    const diff = r2(amount - rows.reduce((n, r) => n + r[k], 0));
    const at = rows.findIndex((r) => r[k] > 0);
    if (diff && at >= 0) rows[at]![k] = r2(rows[at]![k] + diff);
  }
  const out: Record<string, string> = {};
  rows.forEach((r, i) => {
    out[`users__${i}__user_id`] = String(r.id);
    out[`users__${i}__paid_share`] = money(r.paid);
    out[`users__${i}__owed_share`] = money(r.owed);
  });
  return out;
}

/** A Bill outside a mapped group goes between you when you are in it and everyone else in it was linked before it was made. */
function betweenYou(c: SwConfig, b: ObjectRecord<BillData>): boolean {
  const who = [...new Set([...Object.keys(b.data.split.payers), ...Object.keys(owedOf(b.data.amount, b.data.split))])];
  const others = who.filter((p) => p !== 'me');
  return c.auto && who.includes('me') && others.length > 0 && others.every((p) => c.people[p] && b.createdAt >= c.people[p]!.at);
}

/** Where a Bill stands with Splitwise: there as it is here, waiting to go, refused (with what Splitwise said), or held because someone in it is not on Splitwise. */
export type SwState = { k: 'sent' } | { k: 'waiting' } | { k: 'held' } | { k: 'refused'; error: string };

/** Each Bill's place with Splitwise (24 Dec, Rutvij), by the same rules the sync sends by; one that never goes there has none. */
export function swStates(os: LifeOSContext, bills: Array<ObjectRecord<BillData>>): Record<string, SwState> {
  const c = swConfig(os);
  const out: Record<string, SwState> = {};
  if (!c.me) return out;
  for (const b of bills) {
    const there = c.bills?.[b.id];
    const mapped = !!(b.data.groupId && c.groups[b.data.groupId]);
    const failed = c.failed?.[b.id];
    if (there && (there.part || there.sig === billSig(b))) {
      // Its category or photo changed since: those go too. A photo Splitwise refused does not hold the spend up.
      const changed = mapped && lookDue(there, b) && !c.failed?.[`photo:${b.id}`];
      out[b.id] = { k: changed ? 'waiting' : 'sent' };
    } else if (failed?.sig === billSig(b)) out[b.id] = { k: 'refused', error: failed.error };
    else if (mapped) out[b.id] = { k: billUsers(b, c.me.id, c.people) ? 'waiting' : 'held' };
    else if (betweenYou(c, b)) out[b.id] = { k: 'waiting' };
  }
  return out;
}

/** When what is waiting goes. */
export function swWhen(os: LifeOSContext): string {
  const c = swConfig(os);
  return c.signedOut ? 'once you sign in again in Udhari' : c.offline ? 'when you’re back online' : 'in a moment';
}

/** The end of a "saved" message with no signal: it is kept, and goes later. */
export const swQueued = (os: LifeOSContext, billId: string): string => {
  const b = os.records.get<BillData>(billId);
  return b && swConfig(os).offline && swStates(os, [b])[billId]?.k === 'waiting' ? ` · goes to Splitwise ${swWhen(os)}` : '';
};

/** What went to Splitwise, in a line. */
export const swNewsLine = (news: string[]) => (news.length === 1 ? `${news[0]} is on Splitwise now` : `${news.length} spends are on Splitwise now`);

/** The first sync of a mapped group: a Bill and a Splitwise expense with the same kind, currency, amount (within 0.50) and a date within three days are the same. */
export function sameExpense(b: ObjectRecord<BillData>, e: SwExpense): boolean {
  if ((b.data.kind === 'payment') !== !!e.payment) return false;
  if ((b.data.currency || 'INR').toUpperCase() !== (e.currency_code || 'INR').toUpperCase()) return false;
  if (Math.abs(b.data.amount - Number(e.cost)) > 0.5) return false;
  return Math.abs(Date.parse(`${b.data.date}T12:00:00Z`) - Date.parse(`${(e.date ?? '').slice(0, 10)}T12:00:00Z`)) <= 3 * 86_400_000;
}

const words = (s: string) => new Set(s.toLowerCase().normalize('NFKD').replace(/[^a-z ]/g, ' ').split(/\s+/).map((w) => w.replace(/s$/, '')).filter((w) => w.length >= 4));
/** How many words two names share ("Parth's flight", "Parth Flight ticket Vietnam Airlines": 2). */
export const sharedWords = (a: string, b: string) => { const x = words(a); return [...words(b)].filter((w) => x.has(w)).length; };
const keys = (o: Record<string, number>) => Object.keys(o).filter((k) => (o[k] ?? 0) > 0).sort().join(',');
/** Who paid and who owes, as two lists, to tell two expenses of the same price apart. */
const partiesKey = (d: Pick<BillData, 'amount' | 'split'>) => `${keys(d.split.payers)}|${keys(owedOf(d.amount, d.split))}`;

/**
 * The first link of a group: the expense there that is this Bill, or null.
 * The same kind, currency, amount (within 0.50) and people (who paid, who
 * owes), and a date within three days or a word in common; the best fit first.
 */
export function twinOf(b: ObjectRecord<BillData>, candidates: SwExpense[], meId: number, people: SwConfig['people'], groupId: string): SwExpense | null {
  const mine = partiesKey(b.data);
  const near = (e: SwExpense) => Math.abs(Date.parse(`${b.data.date}T12:00:00Z`) - Date.parse(`${(e.date ?? '').slice(0, 10)}T12:00:00Z`)) <= 3 * 86_400_000;
  const fits = candidates
    .filter((e) => (b.data.kind === 'payment') === !!e.payment && (b.data.currency || 'INR').toUpperCase() === (e.currency_code || 'INR').toUpperCase() && Math.abs(b.data.amount - Number(e.cost)) <= 0.5)
    .filter((e) => {
      const d = billFromExpense(e, meId, people, groupId);
      return d ? partiesKey(d) === mine : false;
    })
    .map((e) => ({ e, score: sharedWords(b.title, e.description ?? '') * 2 + (near(e) ? 1 : 0) }))
    .filter((x) => x.score > 0)
    .sort((a, z) => z.score - a.score);
  return fits[0]?.e ?? null;
}

/** Two to four Bills (same kind and currency, within three days of it) that add up to one Splitwise expense, or null. */
export function partsOf(e: SwExpense, bills: Array<ObjectRecord<BillData>>): Array<ObjectRecord<BillData>> | null {
  const cost = Number(e.cost);
  const near = bills.filter((b) => sameExpense({ ...b, data: { ...b.data, amount: cost } }, e)).slice(0, 12);
  const pick = (from: number, left: number, chosen: Array<ObjectRecord<BillData>>): Array<ObjectRecord<BillData>> | null => {
    if (chosen.length >= 2 && Math.abs(left) <= 0.5) return chosen;
    if (chosen.length === 4 || left < -0.5) return null;
    for (let i = from; i < near.length; i++) {
      const got = pick(i + 1, left - near[i]!.data.amount, [...chosen, near[i]!]);
      if (got) return got;
    }
    return null;
  };
  return pick(0, cost, []);
}

/** A Splitwise expense as a Bill's data, when everyone in it is you or linked; else null. */
export function billFromExpense(e: SwExpense, meId: number, people: SwConfig['people'], groupId: string, trip?: { id: string; localCurrency?: string; fxRate?: number } | null): Pick<BillData, 'kind' | 'amount' | 'currency' | 'date' | 'split' | 'groupId'> & Partial<BillData> | null {
  const byId = new Map(Object.entries(people).map(([pid, v]) => [v.sw, pid]));
  const payers: Record<string, number> = {};
  const shares: Record<string, number> = {};
  for (const u of e.users ?? []) {
    const party = u.user_id === meId ? 'me' : byId.get(u.user_id);
    if (!party) return null;
    const pd = Number(u.paid_share) || 0;
    const ow = Number(u.owed_share) || 0;
    if (pd > 0) payers[party] = r2((payers[party] ?? 0) + pd);
    if (ow > 0) shares[party] = r2((shares[party] ?? 0) + ow);
  }
  const amount = Number(e.cost) || 0;
  const currency = (e.currency_code || 'INR').toUpperCase();
  const rate = currency !== 'INR' && trip?.localCurrency === currency ? trip.fxRate : undefined;
  return { kind: e.payment ? 'payment' : 'spend', amount, currency, date: (e.date ?? '').slice(0, 10), split: { payers, method: 'exact', shares }, groupId, ...(trip ? { tripId: trip.id } : {}), ...(rate ? { rate } : {}), inr: billInr({ amount, currency, rate }) };
}

/** ₹ for one of a currency, from your trips (the Japan trip's yen rate). */
export function tripRatesOf(os: LifeOSContext): Record<string, number> {
  if (!os.registry.objects.has('trip')) return {};
  const out: Record<string, number> = {};
  for (const t of os.records.query<{ localCurrency?: string; fxRate?: number; rates?: Record<string, number> }>('trip', {}, { limit: 500 })) {
    Object.assign(out, t.data.rates ?? {});
    if (t.data.localCurrency && t.data.fxRate) out[t.data.localCurrency] = t.data.fxRate;
  }
  return out;
}
/** A Splitwise expense in no linked group as a Bill's data: in its own currency, in rupees at a trip's rate when there is one. */
function looseBill(e: SwExpense, meId: number, people: SwConfig['people'], rates: Record<string, number>) {
  const data = billFromExpense(e, meId, people, '');
  if (!data) return null;
  const { groupId: _none, ...rest } = data;
  const rate = rest.currency !== 'INR' ? rates[rest.currency] : undefined;
  return { ...rest, ...(rate ? { rate, inr: billInr({ amount: rest.amount, currency: rest.currency, rate }) } : {}) };
}

/**
 * A group mapped to a Splitwise group keeps its Bills in step (a trip's
 * expenses and paybacks): each Bill goes there with who paid and each share;
 * a changed one is made again, a deleted one deleted; the first time, what
 * both already have is matched, never doubled; expenses added on Splitwise
 * come in as Bills. A Bill with someone not linked waits until they are.
 */
/** Signed out or offline: the sync stops (what it did so far is kept) and nothing is marked refused. */
const stops = (e: unknown) => e instanceof SplitwiseError && (e.signedOut || e.offline);
/** For calls whose refusal does not matter (a delete of what is already gone): a sign-out or no internet still stops the sync. */
const quiet = (e: unknown) => {
  if (stops(e)) throw e;
};
/** Splitwise refused this one (not a sign-out): note it and carry on with the rest. A sign-out still stops the sync. */
function refused(e: unknown, failed: NonNullable<SwConfig['failed']>, key: string, what: string, sig: string, now: number): void {
  if (stops(e)) throw e;
  failed[key] = { what: what.slice(0, 100), error: (e as Error).message.replace(/^Splitwise: /, '').slice(0, 200), sig, at: now };
}
/** Try again everything Splitwise refused (Udhari's Try again). */
export function retryRefused(os: LifeOSContext): void {
  setSwConfig(os, { failed: {} });
}

/** The Splitwise friend a Person is: the same email, else the same full name, else the only friend with that first name (one not linked to someone else). */
export function matchFriend(person: { title: string; data: { email?: string } }, friends: Array<{ id: number; name: string; email?: string | null }>, taken: Set<number>): { id: number; name: string } | null {
  const free = friends.filter((f) => !taken.has(f.id));
  const email = person.data.email?.trim().toLowerCase();
  const byEmail = email ? free.find((f) => f.email?.trim().toLowerCase() === email) : undefined;
  if (byEmail) return byEmail;
  const full = norm(person.title);
  if (!full) return null;
  const exact = free.filter((f) => norm(f.name) === full);
  if (exact.length === 1) return exact[0]!;
  // "Parth" here and "Parth Shah" there (or the other way round); never two different surnames.
  const words = full.split(' ');
  const firsts = free.filter((f) => {
    const theirs = norm(f.name).split(' ');
    return theirs[0] === words[0] && (theirs.length === 1 || words.length === 1);
  });
  return firsts.length === 1 ? firsts[0]! : null;
}

/**
 * A trip with people (one not over yet): its group goes to Splitwise on its
 * own. Its people already on Splitwise are linked, a Splitwise group of the
 * same name is used or made, and everyone in the trip's group is added to it
 * (a friend by id, anyone else by email, which invites them). Someone with
 * neither waits, and Udhari says so. Off while new shares stay here (auto), and
 * for a group you chose to keep between you.
 */
async function syncTripGroups(os: LifeOSContext, sw: SplitwiseClient, c: SwConfig, me: { id: number }, friends: SwFriend[], groups: SwGroup[], failed: NonNullable<SwConfig['failed']>, result: SyncResult, now: number): Promise<Partial<SwConfig> | null> {
  if (!c.auto || !os.registry.objects.has('trip')) return null;
  const today = new Date(now - 86_400_000).toISOString().slice(0, 10);
  const trips = os.records.query<{ groupId?: string; endDate?: string; destination?: string }>('trip', {}, { limit: 500 }).filter((t) => t.data.groupId && !t.archived && (!t.data.endDate || t.data.endDate >= today));
  if (!trips.length) return null;
  const people = { ...c.people };
  const mapped = { ...c.groups };
  const swGroups = [...c.swGroups];
  const waiting: Record<string, string[]> = {};
  const skip = new Set(c.noGroup ?? []);
  const fr = friends.map((f) => ({ id: f.id, name: friendName(f), email: f.email }));
  result.groupsMade = 0;
  result.addedToGroups = 0;
  for (const gid of [...new Set(trips.map((t) => t.data.groupId!))]) {
    const g = os.records.get<{ memberIds?: string[] }>(gid);
    if (!g || skip.has(gid)) continue;
    const members = (g.data.memberIds ?? []).filter((id) => id !== 'me' && os.records.get(id));
    if (!members.length) continue;
    // Those already on Splitwise, linked.
    for (const pid of members) {
      if (people[pid]) continue;
      const f = matchFriend(os.records.get<{ email?: string }>(pid)!, fr, new Set(Object.values(people).map((v) => v.sw)));
      if (f) people[pid] = { sw: f.id, name: f.name, at: now };
    }
    const name = g.title || 'Trip';
    let swId = mapped[gid];
    let inIt: number[] = swId ? (groups.find((x) => x.id === swId)?.members?.map((m) => m.id) ?? swGroups.find((x) => x.id === swId)?.members?.map((m) => m.id) ?? []) : [];
    if (!swId) {
      if (failed[`newgroup:${gid}`]) continue;
      // One you already made there ("Japan", "Japan trip"): used, not doubled. Its expenses are matched, not sent twice.
      const names = new Set([name, ...trips.filter((t) => t.data.groupId === gid).flatMap((t) => [t.title, t.data.destination ?? '', `${t.data.destination ?? ''} trip`])].map(norm).filter(Boolean));
      const same = groups.find((x) => names.has(norm(x.name)));
      if (same) {
        swId = same.id;
        inIt = same.members?.map((m) => m.id) ?? [];
      } else {
        const ids = members.map((p) => people[p]?.sw).filter((x): x is number => !!x);
        try {
          swId = await sw.createGroup(name, ids);
        } catch (e) {
          refused(e, failed, `newgroup:${gid}`, `Make ${name} on Splitwise`, '', now);
          continue;
        }
        inIt = [me.id, ...ids];
        swGroups.push({ id: swId, name, members: inIt.map((id) => ({ id })) });
        result.groupsMade++;
      }
      mapped[gid] = swId;
    }
    // Everyone in the trip's group, in the Splitwise group too.
    for (const pid of members) {
      const link = people[pid];
      if (link && inIt.includes(link.sw)) continue;
      const key = `member:${gid}:${pid}`;
      if (failed[key]) continue;
      const p = os.records.get<{ email?: string }>(pid)!;
      try {
        if (link) {
          await sw.addToGroup(swId, { user_id: link.sw });
          inIt.push(link.sw);
        } else if (p.data.email?.trim()) {
          const [first, ...rest] = p.title.trim().split(/\s+/);
          const id = await sw.addToGroup(swId, { first_name: first || p.title, last_name: rest.join(' ') || undefined, email: p.data.email.trim() });
          if (id) {
            people[pid] = { sw: id, name: p.title, at: now };
            inIt.push(id);
          }
        } else {
          (waiting[gid] ??= []).push(pid);
          continue;
        }
        result.addedToGroups++;
      } catch (e) {
        refused(e, failed, key, `Add ${p.title} to ${name} on Splitwise`, '', now);
      }
    }
  }
  return { people, groups: mapped, swGroups, waiting };
}

async function syncBills(os: LifeOSContext, sw: SplitwiseClient, c: SwConfig, me: { id: number }, ours: Set<number>, result: SyncResult, now: number, failed: NonNullable<SwConfig['failed']>) {
  const bills = { ...(c.bills ?? {}) };
  const seen = new Set(c.billGroupsSeen ?? []);
  const tracked = new Set(Object.values(bills).map((v) => v.id));
  const paired = new Set(c.pairedV1 ?? []);
  const preLink = new Set(c.preLinkV1 ?? []);
  result.billsSent = 0;
  result.billsMatched = 0;
  result.billsIn = 0;
  result.billsHeld = 0;
  // Splitwise's category ids, read once a sync when a Bill needs one; a Splitwise that will not list them sends no category.
  let catIds: Record<string, number> | null | undefined;
  const categoryOf = async (b: ObjectRecord<BillData>): Promise<{ category_id?: number }> => {
    if (b.data.kind === 'payment') return {};
    if (catIds === undefined) catIds = await Promise.resolve().then(() => sw.categories()).then(swCategoryIds, () => null);
    const id = catIds?.[b.data.category ?? 'other'];
    return id ? { category_id: id } : {};
  };
  const photoOf = (b: ObjectRecord<BillData>): SwFile | undefined => (b.data.receipt ? { uri: b.data.receipt.uri, name: receiptFileName(b), mime: b.data.receipt.mime ?? 'image/jpeg' } : undefined);
  /** A photo Splitwise would not take: shown in Not sent, and tried again next sync (its look kept without it). */
  const photoRefused = (b: ObjectRecord<BillData>, e: unknown): string => {
    failed[`photo:${b.id}`] = { what: `${b.title.slice(0, 80)}: photo`, error: (e as Error).message.replace(/^Splitwise: /, '').slice(0, 200), sig: '', at: now };
    return JSON.stringify([JSON.parse(billLook(b))[0], null]);
  };
  /** Only the category or photo changed: set on the same expense there (its shares and comments stay). */
  const touch = async (b: ObjectRecord<BillData>, swGroup: number) => {
    const prev = bills[b.id]!;
    let look = billLook(b);
    const sentPhoto = prev.look ? (JSON.parse(prev.look) as [unknown, string | null])[1] : null;
    const photo = b.data.receipt && b.data.receipt.uri !== sentPhoto ? photoOf(b) : undefined;
    const p = { cost: money(r2(b.data.amount)), description: b.title.slice(0, 100), group_id: swGroup, ...(await categoryOf(b)), ...receiptNote(b, c.me?.name) };
    try {
      if (photo)
        await sw.updateExpense(prev.id, p, photo).catch((e: unknown) => {
          if (stops(e)) throw e;
          look = photoRefused(b, e);
          return sw.updateExpense(prev.id, p);
        });
      else await sw.updateExpense(prev.id, p);
    } catch (e) {
      // Not changed there this time: tried again next sync.
      if (stops(e)) throw e;
      return;
    }
    if (look === billLook(b)) delete failed[`photo:${b.id}`];
    bills[b.id] = { ...prev, look };
    result.billsUpdated = (result.billsUpdated ?? 0) + 1;
  };
  const send = async (b: ObjectRecord<BillData>, swGroup: number) => {
    const users = billUsers(b, me.id, c.people);
    if (!users) {
      result.billsHeld!++;
      return;
    }
    const sig = billSig(b);
    // Refused before and not changed since: wait for a change or Try again.
    if (failed[b.id]?.sig === sig) return;
    const prev = bills[b.id];
    let id: number;
    let look = billLook(b);
    const p = { cost: money(r2(b.data.amount)), description: b.title.slice(0, 100), currency_code: (b.data.currency || 'INR').toUpperCase(), date: new Date(`${b.data.date}T12:00:00`).toISOString(), group_id: swGroup, payment: b.data.kind === 'payment', ...(await categoryOf(b)), ...receiptNote(b, c.me?.name), ...users };
    const photo = photoOf(b);
    // The signal went while this one was being sent: if Splitwise got it after all, that is the one.
    const there = c.unsure !== b.id ? undefined : (swGroup ? await sw.groupExpenses(swGroup) : await sw.looseExpenses(new Date(Date.parse(`${b.data.date}T00:00:00Z`) - 4 * 86_400_000).toISOString())).find((e) => !e.deleted_at && !tracked.has(e.id) && !ours.has(e.id) && e.description === p.description && sameExpense(b, e));
    try {
      // A photo Splitwise or the phone will not take (gone from the phone, too big) never holds the share up: it goes without, and says so.
      id = there
        ? there.id
        : photo
        ? await sw.createExpense(p, photo).catch((e: unknown) => {
            if (stops(e)) throw e;
            look = photoRefused(b, e);
            return sw.createExpense(p);
          })
        : await sw.createExpense(p);
    } catch (e) {
      if (stops(e)) setSwConfig(os, { unsure: b.id });
      refused(e, failed, b.id, b.title, sig, now);
      result.billsFailed = (result.billsFailed ?? 0) + 1;
      return;
    }
    // The new one is made first, so a refusal never leaves Splitwise without either.
    if (prev) await sw.deleteExpense(prev.id).catch(quiet);
    delete failed[b.id];
    if (look === billLook(b)) delete failed[`photo:${b.id}`];
    bills[b.id] = { id, sig, look };
    tracked.add(id);
    ours.add(id);
    result.billsSent!++;
    result.news.push(b.title);
  };
  // Once: two syncs at once (before they waited for each other) each sent the same Bill; the untracked copy goes.
  let dupesCleaned = c.dupesCleaned;
  if (!dupesCleaned) {
    const sentLoose = Object.entries(bills).map(([id, v]) => [os.records.get<BillData>(id), v] as const).filter((x): x is [ObjectRecord<BillData>, { id: number; sig: string }] => !!x[0] && !(x[0].data.groupId && c.groups[x[0].data.groupId]));
    if (sentLoose.length) {
      const oldest = sentLoose.map(([b]) => b.data.date).sort()[0]!;
      const loose = await sw.looseExpenses(new Date(Date.parse(`${oldest}T00:00:00Z`) - 4 * 86_400_000).toISOString());
      for (const [b, v] of sentLoose) {
        for (const e of loose) {
          if (e.id === v.id || tracked.has(e.id) || e.description !== b.title.slice(0, 100) || !sameExpense(b, e)) continue;
          await sw.deleteExpense(e.id).catch(quiet);
          e.deleted_at = new Date(now).toISOString();
          result.removed++;
        }
      }
    }
    dupesCleaned = true;
  }
  try {
    for (const [groupId, swGroup] of Object.entries(c.groups)) {
      if (!swGroup) continue;
      const local = billsOf(os, { groupId });
      const first = !seen.has(groupId);
      let theirs: SwExpense[];
      try {
        // A whole read the first time, and once more for groups linked before payments read earlier came in (27 Nov).
        theirs = await sw.groupExpenses(swGroup, first || !preLink.has(groupId) ? undefined : c.billsReadAt ? c.billsReadAt - 60_000 : undefined);
        delete failed[`group:${groupId}`];
      } catch (e) {
        // A group Splitwise will not read (deleted there, or you left it): the other groups still sync.
        refused(e, failed, `group:${groupId}`, os.records.get(groupId)?.title ?? 'A group', '', now);
        continue;
      }
      const used = new Set<number>();
      const toSend: Array<ObjectRecord<BillData>> = [];
      const toTouch: Array<ObjectRecord<BillData>> = [];
      // Out: new and changed Bills.
      for (const b of local) {
        const sig = billSig(b);
        let prev: (typeof bills)[string] | undefined = bills[b.id];
        // The first sync after the group is mapped: a Bill sent between you before (outside the group) moves into it, never doubled.
        if (prev && first && !theirs.some((e) => e.id === prev!.id)) {
          await sw.deleteExpense(prev.id).catch(quiet);
          tracked.delete(prev.id);
          delete bills[b.id];
          prev = undefined;
        }
        if (prev && prev.part) continue;
        if (prev && prev.sig === sig) {
          // A Bill that came in from Splitwise is a friend's entry there: never touched.
          if (lookDue(prev, b)) toTouch.push(b);
          continue;
        }
        if (!prev && first) {
          const twin = twinOf(b, theirs.filter((e) => !e.deleted_at && !used.has(e.id) && !tracked.has(e.id)), me.id, c.people, groupId);
          if (twin) {
            used.add(twin.id);
            bills[b.id] = { id: twin.id, sig, look: billLook(b) };
            tracked.add(twin.id);
            ours.add(twin.id);
            result.billsMatched!++;
            continue;
          }
        }
        toSend.push(b);
      }
      // The first time: one expense there that is several Bills here (the same days, adding up to it) is the same money, not missing.
      if (first) {
        for (const e of theirs) {
          if (e.deleted_at || used.has(e.id) || tracked.has(e.id)) continue;
          const parts = partsOf(e, toSend.filter((b) => !bills[b.id]));
          if (!parts) continue;
          used.add(e.id);
          tracked.add(e.id);
          ours.add(e.id);
          for (const b of parts) bills[b.id] = { id: e.id, sig: billSig(b), part: true };
          result.billsMatched! += parts.length;
        }
      }
      // What is missing there goes there.
      for (const b of toSend) if (!bills[b.id]?.part) await send(b, swGroup);
      for (const b of toTouch) await touch(b, swGroup);
      // In: expenses added (or deleted) on Splitwise.
      const trip = os.registry.objects.has('trip') ? os.records.query<{ localCurrency?: string; fxRate?: number }>('trip', { filter: { and: [{ field: 'data.groupId', op: 'eq', value: groupId }] } }, { limit: 1 })[0] : undefined;
      for (const e of theirs) {
        const mineAll = Object.entries(bills).filter(([, v]) => v.id === e.id).map(([id]) => id);
        const mine = mineAll[0];
        if (e.deleted_at) {
          for (const id of mineAll) {
            os.records.delete(id, 'system');
            delete bills[id];
          }
          continue;
        }
        if (mine || used.has(e.id)) continue;
        // Seen before the group was linked: only a payment comes in, and only if it did not settle shares here back then.
        if (ours.has(e.id) && (!e.payment || settledBack(os, e, me.id))) continue;
        const data = billFromExpense(e, me.id, c.people, groupId, trip ? { id: trip.id, localCurrency: trip.data.localCurrency, fxRate: trip.data.fxRate } : null);
        if (!data) continue;
        const b = os.records.create<BillData>({ object: 'bill', title: e.description || 'A Splitwise expense', data: { ...data, ...(e.payment ? {} : { category: guessBillCategory(e.description ?? '') ?? undefined }), sourceKey: `splitwise:${e.id}` } as BillData }, 'system');
        bills[b.id] = { id: e.id, sig: billSig(b), look: billLook(b) };
        ours.add(e.id);
        result.billsIn!++;
      }
      // Once (27 Nov): the first link paired only within three days, so a Bill here and its twin there (Parth's flight, 8 Nov and 23 Aug) were each added to the other side. Pair them now.
      preLink.add(groupId);
      if (first) paired.add(groupId);
      else if (!paired.has(groupId)) {
        const all = await sw.groupExpenses(swGroup).catch((e: unknown) => (quiet(e), theirs));
        const here = billsOf(os, { groupId });
        // Bills that came in from Splitwise (marked since 27 Nov; before, the ones without a trip's key).
        const cameIn = here.filter((x) => bills[x.id] && (!x.data.sourceKey || x.data.sourceKey.startsWith('splitwise:')));
        for (const a of here) {
          if (!bills[a.id] || !a.data.sourceKey || a.data.sourceKey.startsWith('splitwise:') || bills[a.id]!.part) continue;
          const sentId = bills[a.id]!.id;
          const sent = all.find((e) => e.id === sentId);
          // Only a copy LifeOS made (its own name) is deleted; a friend's entry is never touched.
          if (!sent || sent.description !== a.title.slice(0, 100)) continue;
          const twinBill = cameIn.filter((x) => bills[x.id] && bills[x.id]!.id !== sentId).map((x) => ({ x, e: all.find((e) => e.id === bills[x.id]!.id) })).find(({ x, e }) => e && !e.deleted_at && x.id !== a.id && twinOf(a, [e], me.id, c.people, groupId))?.x;
          if (!twinBill) continue;
          await sw.deleteExpense(sentId).catch(quiet);
          bills[a.id] = { id: bills[twinBill.id]!.id, sig: billSig(a) };
          delete bills[twinBill.id];
          os.records.delete(twinBill.id, 'system');
          cameIn.splice(cameIn.indexOf(twinBill), 1);
          result.removed++;
        }
        paired.add(groupId);
      }
      seen.add(groupId);
    }
  } catch (e) {
    // Stopped midway (offline, signed out): what went there already is kept, so the next sync never sends it twice.
    setSwConfig(os, { bills });
    throw e;
  }
  // Any other Bill you are in (a trip or a group not mapped, a payback) with only linked people, made after the last of them was linked: an expense between you.
  // One between two others is not yours to send outside a group (Splitwise refuses it): it waits for its group to be mapped.
  if (c.auto) {
    for (const b of billsOf(os)) {
      if ((b.data.groupId && c.groups[b.data.groupId]) || bills[b.id]?.sig === billSig(b)) continue;
      const who = new Set([...Object.keys(b.data.split.payers), ...Object.keys(owedOf(b.data.amount, b.data.split))]);
      if (!who.has('me')) {
        delete failed[b.id];
        continue;
      }
      if (betweenYou(c, b)) await send(b, 0);
    }
  }
  // A Bill deleted here goes there too.
  for (const [billId, v] of Object.entries(bills)) {
    const b = os.records.get(billId);
    if (b && !b.archived) continue;
    // One of several that are one expense there: that expense stays while the others do.
    if (v.part && Object.entries(bills).some(([id, x]) => id !== billId && x.id === v.id && os.records.get(id))) {
      delete bills[billId];
      continue;
    }
    await sw.deleteExpense(v.id).catch(quiet);
    delete bills[billId];
    result.removed++;
  }
  return { bills, billGroupsSeen: [...seen], billsReadAt: now, dupesCleaned, pairedV1: [...paired], preLinkV1: [...preLink] };
}

export interface SyncResult {
  /** Splitwise groups made for trips, and people added to them, this time. */
  groupsMade?: number;
  addedToGroups?: number;
  pushed: number;
  removed: number;
  paidThere: number;
  settledHere: number;
  /** The names of what was sent, for the message that says so. */
  news: string[];
  /** Bills (a mapped group's, or between you): sent, matched with what Splitwise had, brought in, and held back (someone in them not linked). */
  billsSent?: number;
  billsMatched?: number;
  billsIn?: number;
  billsHeld?: number;
  /** Bills whose category or photo was set on their expense there. */
  billsUpdated?: number;
  /** Refused by Splitwise this time (the reasons are in the config's `failed`). */
  billsFailed?: number;
  sharesFailed?: number;
}

/**
 * One sync: who you are and your friends' balances; then new shares out,
 * deleted ones removed, settle-ups here sent as payments, and payments
 * recorded there settled here.
 */
let running: Promise<SyncResult> | null = null;

/** One sync at a time: a second call while one runs waits for it (two at once each sent the same expense, 27 Nov). */
export function syncSplitwise(os: LifeOSContext, sw: SplitwiseClient, now = Date.now()): Promise<SyncResult> {
  running ??= syncOnce(os, sw, now).finally(() => {
    running = null;
  });
  return running;
}

async function syncOnce(os: LifeOSContext, sw: SplitwiseClient, now: number): Promise<SyncResult> {
  const result: SyncResult = { pushed: 0, removed: 0, paidThere: 0, settledHere: 0, news: [] };
  let c = swConfig(os);
  let keepSoFar: (() => void) | null = null;
  try {
    const user = await sw.me();
    const me = { id: user.id, name: friendName(user) };
    const [friends, groups] = await Promise.all([sw.friends(), sw.groups()]);
    const balances: Record<string, number> = {};
    for (const [personId, link] of Object.entries(c.people)) {
      const f = friends.find((x) => x.id === link.sw);
      if (f) balances[personId] = Math.round(inr(f.balance) * 100) / 100;
    }
    c = setSwConfig(os, { me, signedOut: false, offline: false, balances, friends: friends.map(friendRow), swGroups: groups });
    const pushed = { ...c.pushed };
    const amounts = { ...(c.amounts ?? {}) };
    const sent = new Set(c.sent);
    const ours = new Set(c.ours);
    const failed = { ...(c.failed ?? {}) };
    keepSoFar = () => setSwConfig(os, { pushed, amounts, sent: [...sent], ours: [...ours].slice(-2000), failed });

    // 0. A trip's people: those on Splitwise linked, the trip's group made there, everyone in it.
    const tg = await syncTripGroups(os, sw, c, me, friends, groups, failed, result, now);
    if (tg) c = setSwConfig(os, tg);

    // 1. New shares for linked people, made after you linked them.
    if (c.auto) {
      const open = os.records.query<DebtData>('debt', { filter: { and: [{ field: 'status', op: 'eq', value: 'open' }] } }, { limit: 2000 });
      for (const d of open) {
        const link = c.people[d.data.personId];
        if (!link || d.data.kind === 'payment' || d.createdAt < link.at || (d.data.currency && d.data.currency !== 'INR')) continue;
        // Sent before: made again only when what it is for changed (a game's share went up, you edited it). A Turf share part-paid since is paid back there when it settles.
        if (pushed[d.id]) {
          const sent = amounts[d.id] ?? d.data.amount;
          const share = os.links.forEntity(d.id).map((l) => (l.other.object === 'appearance' ? os.records.get<{ share?: number }>(l.other.id)?.data.share : undefined)).find((n) => typeof n === 'number');
          if (Math.abs(sent - d.data.amount) < 0.01 || (share !== undefined && Math.abs(sent - share) < 0.01)) continue;
        }
        const sig = `${d.data.amount}|${d.data.reason ?? ''}|${d.data.date}|${d.data.direction}`;
        if (failed[d.id]?.sig === sig) continue;
        let id: number;
        try {
          id = await sw.createExpense({ cost: money(d.data.amount), description: (d.data.reason || 'Shared expense').slice(0, 100), currency_code: 'INR', date: new Date(`${d.data.date}T12:00:00`).toISOString(), group_id: (d.data.groupId && c.groups[d.data.groupId]) || 0, ...shareParams(me.id, link.sw, d.data.amount, d.data.direction === 'they_owe') });
        } catch (e) {
          refused(e, failed, d.id, d.data.reason || 'A share', sig, now);
          result.sharesFailed = (result.sharesFailed ?? 0) + 1;
          continue;
        }
        delete failed[d.id];
        // The new one is made first, so a refusal never leaves Splitwise without either.
        if (pushed[d.id]) await sw.deleteExpense(pushed[d.id]!).catch(quiet);
        pushed[d.id] = id;
        amounts[d.id] = d.data.amount;
        ours.add(id);
        result.pushed++;
        result.news.push(d.data.reason || 'A share');
      }
    }

    // 2. A share deleted here (or undone) goes there too.
    for (const [debtId, expenseId] of Object.entries(pushed)) {
      if (os.records.get(debtId)) continue;
      await sw.deleteExpense(expenseId).catch(quiet);
      delete pushed[debtId];
      delete amounts[debtId];
      result.removed++;
    }

    // 2b. A payment sent there for shares settled here, and one of them undone since (a Turf payment taken back): the payment goes there too; what is still settled is paid again below.
    const paidFor = { ...(c.paidFor ?? {}) };
    for (const [expenseId, ids] of Object.entries(paidFor)) {
      if (ids.every((id) => os.records.get<DebtData>(id)?.status === 'settled')) continue;
      await sw.deleteExpense(Number(expenseId)).catch(quiet);
      for (const id of ids) sent.delete(id);
      delete paidFor[expenseId];
      result.removed++;
    }

    // 3. Settled here: one payment there per person, for what was on Splitwise.
    const byPerson = new Map<string, number>();
    const debtsOf = new Map<string, string[]>();
    for (const debtId of Object.keys(pushed)) {
      if (sent.has(debtId)) continue;
      const d = os.records.get<DebtData>(debtId);
      if (!d || d.status !== 'settled' || !c.people[d.data.personId]) continue;
      const sentAmount = amounts[debtId] ?? d.data.amount;
      byPerson.set(d.data.personId, (byPerson.get(d.data.personId) ?? 0) + (d.data.direction === 'they_owe' ? sentAmount : -sentAmount));
      debtsOf.set(d.data.personId, [...(debtsOf.get(d.data.personId) ?? []), debtId]);
      sent.add(debtId);
    }
    for (const [personId, amount] of byPerson) {
      if (Math.abs(amount) < 0.01) continue;
      // They owed you and paid: they paid the payment to you.
      try {
        const id = await sw.createExpense({ payment: true, creation_method: 'payment', description: 'Payment', cost: money(Math.abs(amount)), currency_code: 'INR', date: new Date(now).toISOString(), group_id: 0, ...shareParams(c.people[personId]!.sw, me.id, Math.abs(amount), amount > 0) });
        ours.add(id);
        paidFor[id] = debtsOf.get(personId) ?? [];
        delete failed[`pay:${personId}`];
        result.paidThere++;
      } catch (e) {
        // Not sent: those settled shares go again next time.
        for (const id of debtsOf.get(personId) ?? []) sent.delete(id);
        refused(e, failed, `pay:${personId}`, `Payment with ${c.people[personId]!.name}`, String(amount), now);
      }
    }
    // Payments noted here for what was owed only on Splitwise (undone ones are dropped).
    const queued = c.toSend ?? [];
    const keepQueued = new Set<string>();
    for (const q of queued) {
      const link = c.people[q.personId];
      if (!link || !os.records.get(q.debtId)) continue;
      const key = `queue:${q.debtId}`;
      if (failed[key]?.sig === String(q.amount)) { keepQueued.add(q.debtId); continue; }
      try {
        const id = await sw.createExpense({ payment: true, creation_method: 'payment', description: 'Payment', cost: money(Math.abs(q.amount)), currency_code: 'INR', date: new Date(now).toISOString(), group_id: 0, ...shareParams(link.sw, me.id, Math.abs(q.amount), q.amount > 0) });
        ours.add(id);
        paidFor[id] = [q.debtId];
        delete failed[key];
        result.paidThere++;
      } catch (e) {
        keepQueued.add(q.debtId);
        refused(e, failed, key, `Payment with ${link.name}`, String(q.amount), now);
      }
    }

    // 3b. A trip's or a group's Bills, in a group mapped to a Splitwise group.
    const billState = await syncBills(os, sw, c, me, ours, result, now, failed);

    // 4. Payments recorded on Splitwise settle what is open here, Debts then Bills (a mapped group's payments are its Bills, above).
    const mapped = new Set(Object.values(c.groups));
    const since = c.lastSync ? c.lastSync - 60_000 : now - 7 * 86_400_000;
    const rates = tripRatesOf(os);
    for (const e of await sw.expenses(since)) {
      if (e.group_id && mapped.has(e.group_id)) continue;
      const mineIds = Object.entries(billState.bills).filter(([, v]) => v.id === e.id).map(([id]) => id);
      // Deleted on Splitwise: its Bills here go too.
      if (e.deleted_at) {
        for (const id of mineIds) {
          if (os.records.get(id)) os.records.delete(id, 'system');
          delete billState.bills[id];
          result.removed++;
        }
        continue;
      }
      // One that came in from Splitwise and was changed there: changed here.
      const cameIn = mineIds.map((id) => os.records.get<BillData>(id)).find((b) => b?.data.sourceKey === `splitwise:${e.id}`);
      if (cameIn) {
        const data = looseBill(e, me.id, c.people, rates);
        if (data && billSig({ ...cameIn, data: { ...cameIn.data, ...data } }) !== billSig(cameIn)) {
          const b = os.records.update<BillData>(cameIn.id, { data }, 'system');
          billState.bills[cameIn.id] = { id: e.id, sig: billSig(b) };
          result.billsIn = (result.billsIn ?? 0) + 1;
        }
        continue;
      }
      if (ours.has(e.id)) continue;
      // An expense, or a payment in another currency, between you and people linked before it was made: it comes in as a Bill.
      if (!e.payment || e.currency_code !== 'INR') {
        const made = Date.parse(e.created_at ?? e.date ?? '') || now;
        const others = (e.users ?? []).filter((u) => u.user_id !== me.id);
        const linked = others.every((u) => Object.values(c.people).some((v) => v.sw === u.user_id && made >= v.at));
        const data = linked && others.length < (e.users ?? []).length ? looseBill(e, me.id, c.people, rates) : null;
        if (!data) continue;
        ours.add(e.id);
        const b = os.records.create<BillData>({ object: 'bill', title: e.description || 'A Splitwise expense', data: { ...data, ...(e.payment ? {} : { category: guessBillCategory(e.description ?? '') ?? undefined }), sourceKey: `splitwise:${e.id}` } as BillData }, 'system');
        billState.bills[b.id] = { id: e.id, sig: billSig(b) };
        result.billsIn = (result.billsIn ?? 0) + 1;
        continue;
      }
      ours.add(e.id);
      const payer = e.users.find((u) => Number(u.paid_share) > 0);
      const payee = e.users.find((u) => Number(u.owed_share) > 0);
      if (!payer || !payee) continue;
      const theyPaidMe = payee.user_id === me.id ? personFor(os, payer.user_id) : null;
      const iPaidThem = payer.user_id === me.id ? personFor(os, payee.user_id) : null;
      const personId = theyPaidMe ?? iPaidThem;
      if (!personId) continue;
      const date = (e.date ?? '').slice(0, 10) || new Date(now).toISOString().slice(0, 10);
      const done = applyPayment(os, personId, theyPaidMe ? 'they_owe' : 'i_owe', Number(e.cost), date);
      for (const id of done.settled) sent.add(id);
      // What LifeOS's shares and Bills did not take pays what Turf keeps (his Turf shares); those are settled by it, never paid there again.
      const took = done.settled.reduce((n, id) => n + (os.records.get<DebtData>(id)?.data.amount ?? 0), 0) + (done.billId ? (os.records.get<BillData>(done.billId)?.data.amount ?? 0) : 0);
      const left = Math.round((Number(e.cost) - took) * 100) / 100;
      if (theyPaidMe && left >= 0.5) {
        const openBefore = new Set(os.records.query<DebtData>('debt', { filter: { and: [{ field: 'data.personId', op: 'eq', value: personId }, { field: 'status', op: 'eq', value: 'open' }] } }, { limit: 500 }).map((d) => d.id));
        bus.emit('money.paidElsewhere', { personId, amount: left, date, source: 'splitwise', ref: String(e.id) });
        for (const id of openBefore) if (os.records.get<DebtData>(id)?.status === 'settled') { sent.add(id); result.settledHere++; }
      }
      // A payback Bill made for it is this payment, so it is never sent back.
      const bill = done.billId ? os.records.get<BillData>(done.billId) : null;
      if (bill) billState.bills[bill.id] = { id: e.id, sig: billSig(bill) };
      result.settledHere += done.settled.length + (bill ? 1 : 0);
    }

    // A refused Bill or share that has since been deleted here is no longer waiting.
    for (const key of Object.keys(failed)) if (!key.includes(':') && !os.records.get(key)) delete failed[key];
    // What moved changes what Splitwise says: read the balances again.
    if (result.pushed || result.removed || result.paidThere || result.billsSent || result.billsIn) {
      const after = await sw.friends().catch((e: unknown) => (quiet(e), null));
      if (after) {
        const balances: Record<string, number> = {};
        for (const [personId, link] of Object.entries(c.people)) {
          const f = after.find((x) => x.id === link.sw);
          if (f) balances[personId] = Math.round(inr(f.balance) * 100) / 100;
        }
        setSwConfig(os, { balances, friends: after.map(friendRow) });
      }
    }
    const sentQueue = new Set(queued.map((q) => q.debtId).filter((id) => !keepQueued.has(id)));
    setSwConfig(os, { pushed, amounts, sent: [...sent], ours: [...ours].slice(-2000), lastSync: now, unsure: undefined, ...billState, failed, paidFor, toSend: (swConfig(os).toSend ?? []).filter((q) => !sentQueue.has(q.debtId)) });
    return result;
  } catch (e) {
    keepSoFar?.();
    if (e instanceof SplitwiseError && e.signedOut) setSwConfig(os, { signedOut: true });
    if (e instanceof SplitwiseError && e.offline) setSwConfig(os, { offline: true });
    throw e;
  } finally {
    // Told once, however the sync ended: what went before the signal dropped is there too.
    if (result.news.length) setSwConfig(os, { news: [...(swConfig(os).news ?? []), ...result.news] });
  }
}
