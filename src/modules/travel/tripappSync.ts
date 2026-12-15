import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import type { SourceDef } from '@core/registry/types';
import { notionHttp, NOTION_TOKEN_KEY, type NotionHttp } from '@core/notion/http';
import { importTripApp, TRIP_APP_FORMAT, type TripAppSnapshot } from './importApp';
import type { TravelEvent } from './booked';
import type { OutingData, TripData } from './types';

/**
 * The Japan app and LifeOS in step, through Notion (docs/MODEL.md, *The Japan
 * app and LifeOS in step*, way A). The trip app, while Rutvij has it open,
 * copies every row of its database into the Notion database "Japan trip ·
 * LifeOS sync" (one page per row: Key "bookings/<id>", From app or lifeos,
 * Updated, Removed, Row as base64 JSON) and reads back the rows LifeOS marks
 * From lifeos. This is LifeOS's side, run with the other sources:
 *
 * 1. **In**: rows the app changed since the last pull are kept in a mirror on
 *    the phone; when any came, the mirror is filed as a whole with the same
 *    importer the export file uses (keyed by source key, so nothing doubles).
 *    A row removed there removes what it made here.
 * 2. **Out**: what LifeOS changes on the shared trip goes back on that row's
 *    page, From lifeos: a checklist tick, a note handled, a leg or a thing to
 *    do booked, what is still to pay on a booking, and a spend logged here
 *    (a Bill on the trip that did not come from the app) as a new expense.
 *
 * The integration token is the one People uses (You › Data sources ›
 * Notion); the database must be shared with that integration in Notion. The
 * `secure` collection (references) never goes to Notion.
 */

export const TRIP_APP_SOURCE = 'tripapp';

interface TripLink {
  /** The Notion data source the app writes. */
  dataSource: string;
  /** The app's trip key, as in its export file. */
  key: string;
  destination: string;
  look?: string;
}
/** The trips kept in step this way. */
export const TRIP_LINKS: TripLink[] = [{ dataSource: '43291ce1-3f82-81f6-a4ab-000bc2e9fe76', key: 'japan-dec-2026', destination: 'Japan', look: 'japan' }];

const COLLECTIONS = ['places', 'bookings', 'transport', 'days', 'things', 'events', 'expenses', 'checklist', 'alerts'] as const;
type Row = Record<string, unknown> & { id?: string };
interface MirrorEntry {
  row: Row;
  /** The Notion page that holds it. */
  page: string;
}
interface LinkState {
  mirror: Record<string, MirrorEntry>;
  /** Notion's last_edited_time of the newest row read. */
  pulledTo?: string;
  /** Bill → the expense row LifeOS made for it. */
  bills?: Record<string, string>;
  lastSync?: number;
  error?: string;
}
const stateKey = (link: TripLink) => `travel.tripapp.${link.key}`;
export const tripAppState = (os: LifeOSContext, link: TripLink = TRIP_LINKS[0]!): LinkState => os.settings.get<LinkState>(stateKey(link), { mirror: {} });

/* ------------------------------------------------------------------ */
/* Base64 and UTF-8, by hand (the phone has no TextDecoder to rely on) */
/* ------------------------------------------------------------------ */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function utf8B64(text: string): string {
  const bytes: number[] = [];
  for (const ch of text) {
    let c = ch.codePointAt(0)!;
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < bytes.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < bytes.length ? B64[n & 63]! : '=');
  }
  return out;
}
export function b64Utf8(b64: string): string {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n = (B64.indexOf(clean[i]!) << 18) | (B64.indexOf(clean[i + 1] ?? 'A') << 12) | ((clean[i + 2] ? B64.indexOf(clean[i + 2]!) : 0) << 6) | (clean[i + 3] ? B64.indexOf(clean[i + 3]!) : 0);
    bytes.push((n >> 16) & 255);
    if (clean[i + 2]) bytes.push((n >> 8) & 255);
    if (clean[i + 3]) bytes.push(n & 255);
  }
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i]!;
    const [len, first] = b < 0x80 ? [1, b] : b < 0xe0 ? [2, b & 31] : b < 0xf0 ? [3, b & 15] : [4, b & 7];
    let c = first;
    for (let k = 1; k < len; k++) c = (c << 6) | ((bytes[i + k] ?? 0) & 63);
    out += String.fromCodePoint(c);
    i += len;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Notion rows                                                          */
/* ------------------------------------------------------------------ */

interface NotionPage {
  id: string;
  last_edited_time: string;
  properties: Record<string, { type: string; id?: string; title?: Array<{ plain_text: string }>; rich_text?: Array<{ plain_text: string }>; checkbox?: boolean; select?: { name: string } | null }>;
}
const text = (p: NotionPage['properties'][string] | undefined) => (p?.title ?? p?.rich_text ?? []).map((t) => t.plain_text).join('');
/** Notion takes at most 2,000 characters a piece of text. */
const pieces = (s: string) => {
  const out: Array<{ type: 'text'; text: { content: string } }> = [];
  for (let i = 0; i < s.length; i += 2000) out.push({ type: 'text', text: { content: s.slice(i, i + 2000) } });
  return out.length ? out : [{ type: 'text' as const, text: { content: '' } }];
};
/** Its own updatedAt left out: two copies of one row are the same row whatever their stamps. */
const sameRow = (a: Row | undefined, b: Row | undefined) => {
  const strip = (r: Row | undefined) => JSON.stringify(Object.fromEntries(Object.entries(r ?? {}).filter(([k]) => !['updatedAt', 'editedAt', 'editedBy', 'editedById', 'id'].includes(k)).sort(([x], [y]) => x.localeCompare(y))));
  return strip(a) === strip(b);
};

async function readRow(http: NotionHttp, page: NotionPage): Promise<Row | null> {
  const raw = page.properties.Row;
  let b64 = text(raw);
  // A long row comes back in at most 100 pieces: read the property itself, page by page.
  if ((raw?.rich_text?.length ?? 0) >= 100 && raw?.id) {
    b64 = '';
    let cursor: string | undefined;
    do {
      const r = await http.request<{ results: Array<{ rich_text?: { plain_text: string } }>; next_cursor?: string | null; has_more?: boolean }>('GET', `/pages/${page.id}/properties/${encodeURIComponent(raw.id)}${cursor ? `?start_cursor=${cursor}` : ''}`);
      b64 += r.results.map((x) => x.rich_text?.plain_text ?? '').join('');
      cursor = r.has_more ? r.next_cursor ?? undefined : undefined;
    } while (cursor);
  }
  try {
    return JSON.parse(b64Utf8(b64)) as Row;
  } catch {
    return null;
  }
}

async function query(http: NotionHttp, link: TripLink, since: string | undefined): Promise<NotionPage[]> {
  const out: NotionPage[] = [];
  let cursor: string | undefined;
  const filter = since
    ? { and: [{ property: 'From', select: { equals: 'app' } }, { timestamp: 'last_edited_time', last_edited_time: { on_or_after: new Date(Date.parse(since) - 120_000).toISOString() } }] }
    : undefined;
  do {
    const r = await http.request<{ results: NotionPage[]; has_more: boolean; next_cursor: string | null }>('POST', `/data_sources/${link.dataSource}/query`, {
      page_size: 100,
      sorts: [{ timestamp: 'last_edited_time', direction: 'ascending' }],
      ...(filter ? { filter } : {}),
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor ?? undefined : undefined;
  } while (cursor);
  return out;
}

/** The mirror as the export file's snapshot, for the importer. */
export function snapshotOf(link: TripLink, mirror: Record<string, MirrorEntry>): TripAppSnapshot {
  // A spend LifeOS sent (expenses/lifeos-…) is its own Bill here already: never filed again as the app's.
  const col = (c: string) => Object.entries(mirror).filter(([k]) => k.startsWith(`${c}/`) && !k.startsWith('expenses/lifeos-')).map(([k, v]) => ({ ...v.row, id: k.slice(c.length + 1) }) as Row & { id: string });
  const meta = (mirror['meta/trip']?.row ?? {}) as TripAppSnapshot['meta'];
  return { format: TRIP_APP_FORMAT, key: link.key, destination: link.destination, look: link.look, meta, ...Object.fromEntries(COLLECTIONS.map((c) => [c, col(c)])) } as TripAppSnapshot;
}

/** What a removed row made here (by the importer's source keys). */
const KEY_WORD: Record<string, string> = { places: 'place', bookings: 'booking', transport: 'leg', days: 'day', things: 'thing', events: 'event', expenses: 'expense', checklist: 'check', alerts: 'alert' };

function removeMade(os: LifeOSContext, link: TripLink, key: string): void {
  const [col, id] = key.split('/');
  const word = KEY_WORD[col ?? ''];
  if (!word || !id) return;
  const sk = `tripapp:${link.key}:${word}:${id}`;
  for (const r of os.db.all<{ id: string }>(`SELECT id FROM records WHERE deleted_at IS NULL AND json_extract(data,'$.sourceKey')=?`, [sk])) os.records.delete(r.id, 'system');
}

/* ------------------------------------------------------------------ */
/* Out: what LifeOS changed on the shared trip                          */
/* ------------------------------------------------------------------ */

const bySk = <T,>(os: LifeOSContext, object: string, sk: string) => {
  if (!os.registry.objects.has(object)) return undefined;
  const id = os.db.all<{ id: string }>(`SELECT id FROM records WHERE object=? AND deleted_at IS NULL AND json_extract(data,'$.sourceKey')=? LIMIT 1`, [object, sk])[0]?.id;
  return id ? os.records.get<T>(id) : undefined;
};

/** Each mirrored row as LifeOS now has it (only the fields LifeOS owns), when that differs. */
export function changesFromLifeOS(os: LifeOSContext, link: TripLink, mirror: Record<string, MirrorEntry>, now = Date.now()): Array<{ key: string; row: Row }> {
  const out: Array<{ key: string; row: Row }> = [];
  const stamp = new Date(now).toISOString();
  const sk = (word: string, id: string) => `tripapp:${link.key}:${word}:${id}`;
  for (const [key, { row }] of Object.entries(mirror)) {
    const [col, id] = key.split('/') as [string, string];
    let next: Row | null = null;
    if (col === 'checklist') {
      const t = bySk<Record<string, unknown>>(os, 'task', sk('check', id));
      if (t && (t.status === 'done') !== (row.done === true)) next = { ...row, done: t.status === 'done' };
    } else if (col === 'alerts') {
      const t = bySk<Record<string, unknown>>(os, 'task', sk('alert', id));
      if (t && (t.status === 'done') !== (row.resolved === true)) next = { ...row, resolved: t.status === 'done' };
    } else if (col === 'transport') {
      const e = bySk<TravelEvent>(os, 'event', sk('leg', id));
      const booked = e?.data.plan === 'booked';
      if (e && e.data.kind === 'journey' && booked !== (row.booked === true || row.status === 'Booked')) next = booked ? { ...row, booked: true, status: 'Booked', prevStatus: row.status === 'Booked' ? row.prevStatus : row.status, bookedAt: stamp } : { ...row, booked: false, status: row.prevStatus ?? 'Decided, not booked', bookedAt: stamp };
    } else if (col === 'things') {
      const t = bySk<OutingData>(os, 'outing', sk('thing', id));
      if (t && !!t.data.booked !== (row.booked === true)) next = { ...row, booked: !!t.data.booked, ...(t.data.booked ? { bookedAt: stamp, status: 'Planned' } : {}) };
    } else if (col === 'bookings') {
      const e = bySk<TravelEvent>(os, 'event', sk('booking', id));
      const was = typeof row.outstanding === 'number' ? row.outstanding : Number(row.outstanding);
      if (e && e.data.toPay != null && Number.isFinite(was) && Math.abs(e.data.toPay - was) > 0.5 && (!row.currency || row.currency === e.data.currency)) next = { ...row, outstanding: e.data.toPay };
    }
    if (next) out.push({ key, row: { ...next, updatedAt: stamp } });
  }
  return out;
}

const CAT_BACK: Record<string, string> = { food: 'Food', transport: 'Transport', stays: 'Stay', fun: 'Activities', shopping: 'Shopping', flights: 'Flights', other: 'Other' };

/** A spend LifeOS logged on the trip (a Bill that did not come from the app), as the app's expense row. */
export function expenseRow(os: LifeOSContext, bill: ObjectRecord<Record<string, unknown>>, me: string, now = Date.now()): Row {
  const d = bill.data as { kind?: string; amount: number; currency?: string; inr?: number; date: string; category?: string; notes?: string; split: { payers: Record<string, number>; method: string; shares: Record<string, number> } };
  const name = (party: string) => (party === 'me' ? me : os.records.get(party)?.title?.split(' ')[0] ?? party);
  const names = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [name(k), v]));
  const payers = names(d.split.payers);
  return {
    what: bill.title, amount: d.amount, currency: d.currency ?? 'INR', inr: d.inr, date: d.date,
    category: d.kind === 'payment' ? 'Settlement' : CAT_BACK[d.category ?? 'other'] ?? 'Other', payment: d.kind === 'payment',
    payers, paidBy: Object.keys(payers)[0], shares: names(d.split.shares), forWho: Object.keys(names(d.split.shares)), split: d.split.method,
    notes: d.notes ?? 'Logged in LifeOS', updatedAt: new Date(now).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* The sync                                                             */
/* ------------------------------------------------------------------ */

export interface TripAppSyncResult {
  pulled: number;
  removed: number;
  pushed: number;
  filed: boolean;
}

export async function syncTripApp(os: LifeOSContext, http: NotionHttp, link: TripLink = TRIP_LINKS[0]!, now = Date.now()): Promise<TripAppSyncResult> {
  const st: LinkState = tripAppState(os, link);
  const mirror = { ...st.mirror };
  const result: TripAppSyncResult = { pulled: 0, removed: 0, pushed: 0, filed: false };
  const first = !st.pulledTo || !Object.keys(mirror).length;
  let newest = st.pulledTo;

  // 1. In.
  for (const page of await query(http, link, first ? undefined : st.pulledTo)) {
    const key = text(page.properties.Key);
    if (!newest || page.last_edited_time > newest) newest = page.last_edited_time;
    if (!key || !/^(meta|places|bookings|transport|days|things|events|expenses|checklist|alerts)\//.test(key)) continue;
    if (page.properties.Removed?.checkbox) {
      if (mirror[key]) {
        delete mirror[key];
        removeMade(os, link, key);
        result.removed++;
      }
      continue;
    }
    const row = await readRow(http, page);
    if (!row) continue;
    if (mirror[key] && sameRow(mirror[key]!.row, row)) {
      mirror[key] = { row, page: page.id };
      continue;
    }
    mirror[key] = { row, page: page.id };
    result.pulled++;
  }
  if (result.pulled || result.removed || first) {
    const snap = snapshotOf(link, mirror);
    if (snap.meta && Object.keys(snap.meta).length) {
      importTripApp(os, snap, { me: snap.meta.travellers?.[0], partial: true });
      result.filed = true;
    }
  }

  // 2. Out: rows LifeOS changed, on their own pages.
  const put = async (pageId: string, key: string, row: Row | null) => {
    await http.request('PATCH', `/pages/${pageId}`, {
      properties: { From: { select: { name: 'lifeos' } }, Updated: { rich_text: pieces(new Date(now).toISOString()) }, Removed: { checkbox: !row }, Row: { rich_text: row ? pieces(utf8B64(JSON.stringify(row))) : pieces('') } },
    });
    if (row) mirror[key] = { row, page: pageId };
    else delete mirror[key];
    result.pushed++;
  };
  for (const c of changesFromLifeOS(os, link, mirror, now)) await put(mirror[c.key]!.page, c.key, c.row);

  // Spends logged here on this trip, new to the app.
  const trip = os.registry.objects.has('trip') ? os.db.all<{ id: string }>(`SELECT id FROM records WHERE object='trip' AND deleted_at IS NULL AND json_extract(data,'$.sourceKey')=? LIMIT 1`, [`tripapp:${link.key}`])[0] : undefined;
  const bills = { ...(st.bills ?? {}) };
  if (trip && os.registry.objects.has('bill')) {
    const me = (mirror['meta/trip']?.row.travellers as string[] | undefined)?.[0] ?? 'Me';
    const mine = os.records.query<Record<string, unknown>>('bill', { filter: { and: [{ field: 'data.tripId', op: 'eq', value: trip.id }] } }, { limit: 2000 }).filter((b) => !b.data.sourceKey);
    for (const b of mine) {
      const key = bills[b.id] ?? `expenses/lifeos-${b.id}`;
      const row = expenseRow(os, b, me, now);
      if (mirror[key] && sameRow(mirror[key]!.row, row)) continue;
      if (mirror[key]) await put(mirror[key]!.page, key, row);
      else {
        const page = await http.request<{ id: string }>('POST', '/pages', {
          parent: { type: 'data_source_id', data_source_id: link.dataSource },
          properties: { Key: { title: pieces(key) }, Collection: { select: { name: 'expenses' } }, From: { select: { name: 'lifeos' } }, Updated: { rich_text: pieces(new Date(now).toISOString()) }, Removed: { checkbox: false }, Row: { rich_text: pieces(utf8B64(JSON.stringify(row))) } },
        });
        mirror[key] = { row, page: page.id };
        result.pushed++;
      }
      bills[b.id] = key;
    }
    // One deleted here goes there too.
    for (const [billId, key] of Object.entries(bills)) {
      if (mine.some((b) => b.id === billId)) continue;
      if (mirror[key]) await put(mirror[key]!.page, key, null);
      delete bills[billId];
    }
  }

  os.settings.set(stateKey(link), { mirror, pulledTo: newest, bills, lastSync: now } satisfies LinkState);
  return result;
}

/** The trip app as a source: runs with the others (on opening the app, pull to refresh) once the Notion token is in. */
export const tripAppSource: SourceDef = {
  id: TRIP_APP_SOURCE,
  label: 'Japan trip app (via Notion)',
  modules: ['travel'],
  permission: 'Notion token',
  kind: 'readings',
  available: async (os) => !!(await os.device?.secrets?.get(NOTION_TOKEN_KEY)),
  sync: async (os) => {
    const token = await os.device?.secrets?.get(NOTION_TOKEN_KEY);
    if (!token) return { filed: 0 };
    let filed = 0;
    for (const link of TRIP_LINKS) {
      try {
        const r = await syncTripApp(os, notionHttp(token), link);
        filed += r.pulled + r.removed + r.pushed;
        if (tripAppState(os, link).error) os.settings.set(stateKey(link), { ...tripAppState(os, link), error: undefined });
      } catch (e) {
        os.settings.set(stateKey(link), { ...tripAppState(os, link), error: (e as Error).message.slice(0, 200) });
      }
    }
    return { filed, cursor: String(Date.now()) };
  },
};

export type { TripData };
