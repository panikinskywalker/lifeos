import type { LifeOSContext } from '@core/registry/context';
import type { ObjectRecord } from '@core/domain/types';
import { owedOf } from '@core/money/split';
import { balances, type DebtData } from '@modules/finance/split';
import { billsOf, type BillData } from '@modules/finance/bills';
import { swConfig, tripRatesOf as tripRates } from '@modules/finance/splitwise';

/**
 * What Udhari's home shows (NR-Udhari-Home): everyone's net with you, from
 * LifeOS's own shares (Debts) and Bills, so it works signed out of Splitwise
 * too; each group's net for you; and what moved lately.
 */

export interface PersonRow {
  /** A Person's id, or `sw:<friend id>` for a Splitwise friend not linked to anyone. */
  personId: string;
  name: string;
  /** + they owe you, − you owe them. */
  amount: number;
  /** What it is for: the shares' and Bills' names, newest first. */
  tags: string[];
  /** Days since their oldest open share, when it is a while (14 days or more). */
  oldestDays: number | null;
  linked: boolean;
  open: Array<ObjectRecord<DebtData>>;
  /** What Splitwise says (+ to you), when you are signed in and they are a Splitwise friend. */
  swAmount: number | null;
  /** Their Splitwise friend, linked or not. */
  friendId: number | null;
  /** Only on Splitwise: no one in People is linked to them yet. */
  swOnly: boolean;
  /** Splitwise's balance in other currencies, as Splitwise keeps them (JPY 10,653); counted in swAmount at a trip's rate when one is known. */
  swOther: Record<string, number>;
  /** Where it comes from: each group's part (a trip, Football) and what is just between you, the most first. */
  by: Array<{ title: string; amount: number }>;
}

/** A friend's Splitwise balance in rupees: rupees, and other currencies at a trip's rate. */
function swRupees(f: { balance?: number; other?: Record<string, number> }, rates: Record<string, number>): number {
  return Math.round(((f.balance ?? 0) + Object.entries(f.other ?? {}).reduce((n, [cur, v]) => n + (rates[cur] ? v * rates[cur]! : 0), 0)) * 100) / 100;
}

/** What Splitwise says over all your friends, in rupees, and what is left in currencies with no rate. */
export function swTotals(os: LifeOSContext): { to: number; owe: number; unrated: Record<string, number> } {
  const c = swConfig(os);
  const rates = tripRates(os);
  const unrated: Record<string, number> = {};
  let to = 0;
  let owe = 0;
  for (const f of c.friends) {
    const n = swRupees(f, rates);
    if (n > 0) to += n;
    else owe -= n;
    for (const [cur, v] of Object.entries(f.other ?? {})) if (!rates[cur]) unrated[cur] = (unrated[cur] ?? 0) + v;
  }
  return { to, owe, unrated };
}

const DAY = 86_400_000;
const daysSince = (date: string, now: number) => Math.floor((now - Date.parse(`${date}T00:00:00`)) / DAY);
/** "Turf at Wings", "Turf · Joggers 7", "Visa fee (Parth)" → "Turf", "Turf", "Visa fee": the place and the person go, the thing stays. */
const tagOf = (s: string) => s.replace(/( at | · ).*$/, '').replace(/\s*\(.*\)$/, '').replace(/^(.+) paid (.+)$/, '').trim();
const parties = (b: ObjectRecord<BillData>) => new Set([...Object.keys(b.data.split.payers), ...Object.keys(owedOf(b.data.amount, b.data.split))]);

function openDebts(os: LifeOSContext): Array<ObjectRecord<DebtData>> {
  return os.records.query<DebtData>('debt', { filter: { and: [{ field: 'status', op: 'neq', value: 'settled' }] }, sort: [{ field: 'data.date', dir: 'asc' }] }, { limit: 10000 });
}

export function udhariPeople(os: LifeOSContext, now = Date.now()): { owe: PersonRow[]; owed: PersonRow[]; settled: PersonRow[] } {
  const c = swConfig(os);
  const debts = openDebts(os);
  const bills = billsOf(os);
  // Each group's balances, once: a person's part in each, and what is left is just between you.
  const groupIds = [...new Set([...debts.map((d) => d.data.groupId), ...bills.map((b) => b.data.groupId)].filter((g): g is string => !!g))];
  const perGroup = groupIds.map((g) => ({ title: os.records.get(g)?.title ?? 'A group', amounts: new Map(balances(os, g).map((b) => [b.personId, b.amount])) }));
  const byOf = (personId: string, amount: number) => {
    const parts = perGroup.map((g) => ({ title: g.title, amount: g.amounts.get(personId) ?? 0 })).filter((p) => Math.abs(p.amount) >= 1);
    const rest = Math.round((amount - parts.reduce((n, p) => n + p.amount, 0)) * 100) / 100;
    if (Math.abs(rest) >= 1) parts.push({ title: 'Between you', amount: rest });
    return parts.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  };
  const row = (personId: string, amount: number): PersonRow => {
    const open = debts.filter((d) => d.data.personId === personId);
    const mine = bills.filter((b) => b.data.kind === 'spend' && parties(b).has(personId));
    // What it is for, the most money first.
    const by = new Map<string, number>();
    for (const [what, n] of [...open.map((d) => [d.data.reason ?? '', d.data.amount] as const), ...mine.map((b) => [b.title, b.data.inr ?? b.data.amount] as const)]) {
      const tag = tagOf(what);
      if (tag) by.set(tag, (by.get(tag) ?? 0) + n);
    }
    const tags = [...by.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag).slice(0, 3);
    const oldest = open[0] ? daysSince(open[0].data.date, now) : null;
    const link = c.people[personId];
    const friend = link ? c.friends.find((f) => f.id === link.sw) : undefined;
    return { personId, name: os.records.get(personId)?.title ?? 'Someone', amount, tags, oldestDays: oldest !== null && oldest >= 14 ? oldest : null, linked: !!link, open, swAmount: signedIn && friend ? swRupees(friend, rates) : null, friendId: link?.sw ?? null, swOnly: false, swOther: friend?.other ?? {}, by: byOf(personId, amount) };
  };
  const signedIn = !!c.me && !c.signedOut;
  const rates = tripRates(os);
  const all = balances(os).map((b) => row(b.personId, b.amount));
  if (signedIn) {
    // Everyone Splitwise has a balance with: linked people LifeOS has as square, and friends no one is linked to yet.
    const shown = new Set(all.map((r) => r.personId));
    for (const f of c.friends) {
      if (Math.abs(swRupees(f, rates)) < 1 && !Object.keys(f.other ?? {}).length) continue;
      const pid = Object.entries(c.people).find(([, v]) => v.sw === f.id)?.[0];
      if (pid && shown.has(pid)) continue;
      all.push(pid ? row(pid, 0) : { personId: `sw:${f.id}`, name: f.name, amount: 0, tags: [], oldestDays: null, linked: false, open: [], swAmount: swRupees(f, rates), friendId: f.id, swOnly: true, swOther: f.other ?? {}, by: [] });
    }
  }
  const sideOf = (r: PersonRow) => r.amount || r.swAmount || 0;
  all.sort((a, b) => Math.abs(sideOf(b)) - Math.abs(sideOf(a)));
  // Settled lately: shares settled in the last 60 days with someone now square.
  const since = now - 60 * DAY;
  const square = new Set(all.map((r) => r.personId));
  const settledIds = [...new Set(os.records.query<DebtData>('debt', { filter: { and: [{ field: 'status', op: 'eq', value: 'settled' }] } }, { limit: 5000 }).filter((d) => d.updatedAt >= since && !square.has(d.data.personId)).map((d) => d.data.personId))];
  return {
    owe: all.filter((r) => sideOf(r) > 0),
    owed: all.filter((r) => sideOf(r) < 0),
    settled: settledIds.filter((id) => os.records.get(id)).map((id) => row(id, 0)),
  };
}

export interface GroupRow {
  id: string;
  title: string;
  memberIds: string[];
  sub: string;
  /** + owed to you in it, − you owe in it. */
  net: number;
}

/** Groups with shares or Bills, each with your net in it, the biggest first. */
export function udhariGroups(os: LifeOSContext): GroupRow[] {
  const ids = new Set([...openDebts(os).map((d) => d.data.groupId), ...billsOf(os).map((b) => b.data.groupId)].filter((g): g is string => !!g));
  return [...ids]
    .map((id) => {
      const g = os.records.get<{ kind?: string }>(id);
      if (!g) return null;
      const memberIds = os.groups.members(id).map((m) => m.memberId);
      const net = Math.round(balances(os, id).reduce((n, b) => n + b.amount, 0) * 100) / 100;
      const kind = g.data.kind ? g.data.kind[0]!.toUpperCase() + g.data.kind.slice(1) : null;
      return { id, title: g.title, memberIds, sub: [`${memberIds.length + 1} of you`, kind].filter(Boolean).join(' · '), net };
    })
    .filter((g): g is GroupRow => !!g)
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
}

export interface ActivityRow {
  key: string;
  date: string;
  /** For the same day, the newest first. */
  at: number;
  title: string;
  sub: string;
  /** + to you, − from you; null when nothing is owed by it (a payback). */
  amount: number;
  payment: boolean;
  route: string;
}

/**
 * What moved lately, newest first: paybacks and settle-ups, shares (a game's
 * many shares as one line) and Bills, each with what it means for you.
 */
export function udhariActivity(os: LifeOSContext, limit = 8): ActivityRow[] {
  const name = (id: string) => (id === 'me' ? 'You' : (os.records.get(id)?.title ?? 'Someone').split(' ')[0]!);
  const money = (n: number) => os.format.currency(Math.round(Math.abs(n)));
  const rows: ActivityRow[] = [];
  const debts = os.records.query<DebtData>('debt', { sort: [{ field: 'data.date', dir: 'desc' }] }, { limit: 300 });
  const games = new Map<string, Array<ObjectRecord<DebtData>>>();
  for (const d of debts) {
    if (d.data.kind === 'payment') {
      // A settle-up: "they owed you" is saved as the money coming your way.
      const toYou = d.data.direction === 'i_owe';
      rows.push({ key: d.id, date: d.data.date, at: d.createdAt, title: toYou ? `${name(d.data.personId)} paid you` : `You paid ${name(d.data.personId)}`, sub: d.data.reason === 'Paid, on Splitwise' ? 'from the bank text · recorded on Splitwise' : d.data.transactionId ? 'from the bank text · settled' : 'settled up', amount: toYou ? d.data.amount : -d.data.amount, payment: true, route: `/entity/debt/${d.id}` });
      continue;
    }
    const k = `${d.data.transactionId ?? d.data.reason}|${d.data.date}|${d.data.direction}`;
    games.set(k, [...(games.get(k) ?? []), d]);
  }
  for (const list of games.values()) {
    const d = list[0]!;
    const total = list.reduce((n, x) => n + x.data.amount, 0);
    const theyOwe = d.data.direction === 'they_owe';
    const open = list.filter((x) => x.status !== 'settled').length;
    const sub = list.length > 1 ? `${list.length} shares · ${open} open` : `${theyOwe ? `${name(d.data.personId)} owes you` : `you owe ${name(d.data.personId)}`}${d.status === 'settled' ? ' · settled' : ''}`;
    rows.push({ key: d.id, date: d.data.date, at: d.createdAt, title: d.data.reason || 'A share', sub, amount: theyOwe ? total : -total, payment: false, route: list.length > 1 && d.data.transactionId ? `/entity/transaction/${d.data.transactionId}` : `/entity/debt/${d.id}` });
  }
  for (const b of billsOf(os).slice(0, 200)) {
    const owed = owedOf(b.data.amount, b.data.split);
    const paid = b.data.split.payers;
    const rate = b.data.amount ? (b.data.inr ?? b.data.amount) / b.data.amount : 1;
    if (b.data.kind === 'payment') {
      const from = Object.keys(paid)[0] ?? 'me';
      const to = Object.keys(owed)[0] ?? 'me';
      if (from !== 'me' && to !== 'me') continue;
      rows.push({ key: b.id, date: b.data.date, at: b.createdAt, title: `${name(from)} paid ${to === 'me' ? 'you' : name(to)}`, sub: b.title, amount: (from === 'me' ? -1 : 1) * b.data.amount * rate, payment: true, route: `/entity/bill/${b.id}` });
      continue;
    }
    if (!(('me' in paid) || ('me' in owed))) continue;
    const net = ((paid.me ?? 0) - (owed.me ?? 0)) * rate;
    rows.push({ key: b.id, date: b.data.date, at: b.createdAt, title: b.title, sub: paid.me ? `you paid ${money(paid.me * rate)}${Math.abs(net) >= 1 ? ` · ${money(net)} to you` : ''}` : `${name(Object.keys(paid)[0] ?? 'me')} paid · your share ${money((owed.me ?? 0) * rate)}`, amount: net, payment: false, route: `/entity/bill/${b.id}` });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at).slice(0, limit);
}

export interface RecordRow {
  key: string;
  date: string;
  title: string;
  sub: string;
  /** + to you, − from you. */
  amount: number;
  route: string;
  /** The group it is in (a trip, Football), or "Between you". */
  group: string;
  /** When nothing is owed to or by you from it: whose it was ("your own ₹4,000", "Parth's own ₹2,200"). */
  aside?: string;
  /** A payback (money that moved to settle), not an expense: shown in its own colour. */
  payment?: boolean;
}

/** Splitwise's expenses LifeOS has no record of: not a Bill, a share or a payment it sent or brought in. The rest are the same ones twice. */
export function onlyOnSplitwise<T extends { id: number }>(list: T[], c: { bills?: Record<string, { id: number }>; pushed: Record<string, number>; paidFor?: Record<string, string[]> }): T[] {
  const here = new Set([...Object.values(c.bills ?? {}).map((b) => b.id), ...Object.values(c.pushed), ...Object.keys(c.paidFor ?? {}).map(Number)]);
  return list.filter((e) => !here.has(e.id));
}

/** Everyone who paid paid exactly their own share. */
const eachOwn = (owed: Record<string, number>, paid: Record<string, number>) => Object.keys(paid).length > 1 && Object.keys(paid).every((p) => Math.abs((paid[p] ?? 0) - (owed[p] ?? 0)) < 0.01);

/** What an expense leaves between you and them, from what each is up or down on it: nothing when you each paid your own. */
const betweenUs = (me: number, them: number) => (me > 0 && them < 0 ? Math.min(me, -them) : me < 0 && them > 0 ? -Math.min(-me, them) : 0);

/** What LifeOS has with one person, newest first: their shares and the Bills they are in, each with what it means for you. */
export function personRecords(os: LifeOSContext, personId: string): RecordRow[] {
  const rows: RecordRow[] = [];
  const groupOf = (id?: string | null) => (id ? (os.records.get(id)?.title ?? 'A group') : 'Between you');
  for (const d of os.records.query<DebtData>('debt', { filter: { and: [{ field: 'data.personId', op: 'eq', value: personId }] }, sort: [{ field: 'data.date', dir: 'desc' }] }, { limit: 40 })) {
    const toYou = d.data.kind === 'payment' ? d.data.direction === 'i_owe' : d.data.direction === 'they_owe';
    rows.push({ key: d.id, date: d.data.date, title: d.data.kind === 'payment' ? (toYou ? 'They paid you' : 'You paid them') : d.data.reason || 'A share', sub: d.data.kind === 'payment' ? 'settled' : `${toYou ? 'owes you' : 'you owe'}${d.status === 'settled' ? ' · settled' : ''}`, amount: toYou ? d.data.amount : -d.data.amount, route: `/entity/debt/${d.id}`, group: groupOf(d.data.groupId), payment: d.data.kind === 'payment' });
  }
  for (const b of billsOf(os).filter((x) => parties(x).has(personId)).slice(0, 40)) {
    const owed = owedOf(b.data.amount, b.data.split);
    const paid = b.data.split.payers;
    const rate = b.data.amount ? (b.data.inr ?? b.data.amount) / b.data.amount : 1;
    // Between the two of you: what they owe you from it, less what you owe them.
    // A payback is money moving: + when they paid you, − when you paid them. An expense is what it leaves owed between you.
    const net = b.data.kind === 'payment'
      ? paid[personId] && owed.me ? owed.me : paid.me && owed[personId] ? -owed[personId]! : 0
      : betweenUs((paid.me ?? 0) - (owed.me ?? 0), (paid[personId] ?? 0) - (owed[personId] ?? 0));
    rows.push({ key: b.id, date: b.data.date, title: b.title, sub: b.data.kind === 'payment' ? 'a payback' : eachOwn(owed, paid) ? `you each paid your own · yours ${os.format.currency(Math.round((owed.me ?? 0) * rate))}` : paid.me ? 'you paid' : paid[personId] ? 'they paid' : 'someone else paid', amount: net * rate, route: `/entity/bill/${b.id}`, group: groupOf(b.data.groupId), payment: b.data.kind === 'payment', aside: Math.abs(net) < 0.005 ? asideOf(os, rate, owed, paid, b.data.kind === 'payment', b.data.amount) : undefined });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * A group's page (Splitwise's group screen): its expenses and paybacks, newest
 * first, each with what it means for you (a game's many shares as one line),
 * and each member's balance with you in it.
 */
export function groupRecords(os: LifeOSContext, groupId: string): RecordRow[] {
  const rows: RecordRow[] = [];
  const title = os.records.get(groupId)?.title ?? 'A group';
  const games = new Map<string, Array<ObjectRecord<DebtData>>>();
  for (const d of os.records.query<DebtData>('debt', { filter: { and: [{ field: 'data.groupId', op: 'eq', value: groupId }] }, sort: [{ field: 'data.date', dir: 'desc' }] }, { limit: 500 })) {
    const k = `${d.data.transactionId ?? d.data.reason}|${d.data.date}|${d.data.kind}`;
    games.set(k, [...(games.get(k) ?? []), d]);
  }
  for (const list of games.values()) {
    const d = list[0]!;
    const toYou = (x: ObjectRecord<DebtData>) => (x.data.kind === 'payment' ? x.data.direction === 'i_owe' : x.data.direction === 'they_owe');
    const net = list.reduce((n, x) => n + (toYou(x) ? x.data.amount : -x.data.amount), 0);
    const open = list.filter((x) => x.status !== 'settled').length;
    rows.push({ key: d.id, date: d.data.date, title: d.data.kind === 'payment' ? 'A payback' : d.data.reason || 'A share', sub: list.length > 1 ? `${list.length} shares · ${open} open` : `${toYou(d) ? `${os.records.get(d.data.personId)?.title.split(' ')[0] ?? 'Someone'} owes you` : `you owe ${os.records.get(d.data.personId)?.title.split(' ')[0] ?? 'someone'}`}${d.status === 'settled' ? ' · settled' : ''}`, amount: net, route: `/entity/debt/${d.id}`, group: title, payment: d.data.kind === 'payment' });
  }
  const name = (id: string) => (id === 'me' ? 'you' : (os.records.get(id)?.title ?? 'someone').split(' ')[0]!);
  for (const b of billsOf(os, { groupId })) {
    const owed = owedOf(b.data.amount, b.data.split);
    const paid = b.data.split.payers;
    const rate = b.data.amount ? (b.data.inr ?? b.data.amount) / b.data.amount : 1;
    const payers = Object.keys(paid);
    // A payback is money moving: + when it came to you, − when you paid it, nothing between two others. An expense is what it leaves owed.
    const net = b.data.kind === 'payment' ? ((owed.me ?? 0) - (paid.me ?? 0)) * rate : ((paid.me ?? 0) - (owed.me ?? 0)) * rate;
    const cur = (n: number) => os.format.currency(Math.round(n * rate));
    const sub = b.data.kind === 'payment'
      ? `${name(payers[0] ?? 'me')} paid ${name(Object.keys(owed)[0] ?? 'me')} back`
      : eachOwn(owed, paid) && owed.me ? `you each paid your own · yours ${cur(owed.me)}` : payers.length > 1 ? `${cur(b.data.amount)} · each paid their own share` : paid.me ? `you paid ${cur(b.data.amount)}${owed.me ? ` · your share ${cur(owed.me)}` : ''}` : `${name(payers[0] ?? 'me')} paid ${cur(b.data.amount)}${owed.me ? ` · your share ${cur(owed.me)}` : ''}`;
    rows.push({ key: b.id, date: b.data.date, title: b.title, sub, amount: net, route: `/entity/bill/${b.id}`, group: title, payment: b.data.kind === 'payment', aside: Math.abs(net) < 0.5 ? asideOf(os, rate, owed, paid, b.data.kind === 'payment', b.data.amount) : undefined });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Nothing owed to or by you: whose it was. Your own spend, someone's own, or
 * money between two others. When everyone paid their own share it says yours
 * ("you paid your ₹120"), not the bill's total, so it never reads as yours.
 */
function asideOf(os: LifeOSContext, rate: number, owed: Record<string, number>, paid: Record<string, number>, payment: boolean, total: number): string {
  const name = (id: string) => (os.records.get(id)?.title ?? 'someone').split(' ')[0]!;
  const cur = (n: number) => os.format.currency(Math.round(n * rate));
  if (payment) return `between others ${cur(total)}`;
  const who = Object.keys(owed).filter((p) => (owed[p] ?? 0) > 0.005);
  if (who.length === 1 && who[0] === 'me') return `your own ${cur(total)}`;
  if (who.length === 1) return `${name(who[0]!)}'s own, not yours`;
  if (Object.keys(paid).length > 1 && Object.keys(paid).every((p) => Math.abs((paid[p] ?? 0) - (owed[p] ?? 0)) < 0.01)) return `each their own ${cur(total)}`;
  return 'theirs, not yours';
}

/** Each member's balance with you in a group (+ they owe you), the most first. */
export function groupBalances(os: LifeOSContext, groupId: string): Array<{ personId: string; name: string; amount: number }> {
  return balances(os, groupId).map((b) => ({ ...b, name: os.records.get(b.personId)?.title ?? 'Someone' }));
}
