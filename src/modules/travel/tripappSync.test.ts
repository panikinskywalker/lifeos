import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import type { NotionHttp } from '@core/notion/http';
import { crmModule } from '../crm';
import { financeModule, makeBill } from '../finance';
import { projectsModule } from '../projects';
import { placesModule } from '../places';
import { b64Utf8, setTicketBooked, syncTripApp, travelModule, tripAppState, utf8B64, type TravelEvent } from '.';

/**
 * The trip app and LifeOS in step through Notion (MODEL.md, way A), against a
 * made-up Notion database: the app's rows come in and are filed; a row removed
 * there is removed here; a tick, a booked leg and a spend logged here go back
 * on their pages, From lifeos; nothing LifeOS sent is filed twice.
 */

const LINK = { dataSource: 'ds-test', key: 'sync-sample', destination: 'Japan', look: 'japan' };

class FakeNotion implements NotionHttp {
  pages = new Map<string, { key: string; from: string; removed: boolean; row: string; edited: string }>();
  clock = Date.parse('2026-12-10T10:00:00Z');
  next = 1;
  put(key: string, row: unknown, from = 'app') {
    const id = [...this.pages].find(([, p]) => p.key === key)?.[0] ?? `p${this.next++}`;
    this.pages.set(id, { key, from, removed: false, row: utf8B64(JSON.stringify(row)), edited: new Date((this.clock += 60_000)).toISOString() });
    return id;
  }
  remove(key: string) {
    const [id, p] = [...this.pages].find(([, x]) => x.key === key)!;
    this.pages.set(id, { ...p, removed: true, from: 'app', edited: new Date((this.clock += 60_000)).toISOString() });
  }
  rowOf(key: string) {
    const p = [...this.pages.values()].find((x) => x.key === key)!;
    return { from: p.from, removed: p.removed, row: p.row ? JSON.parse(b64Utf8(p.row)) : null };
  }
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const b = body as Record<string, any>;
    if (method === 'POST' && path.endsWith('/query')) {
      const since = b.filter?.and?.[1]?.last_edited_time?.on_or_after as string | undefined;
      const results = [...this.pages]
        .filter(([, p]) => !b.filter || (p.from === 'app' && (!since || p.edited >= since)))
        .sort(([, a], [, c]) => a.edited.localeCompare(c.edited))
        .map(([id, p]) => ({ id, last_edited_time: p.edited, properties: { Key: { type: 'title', title: [{ plain_text: p.key }] }, Removed: { type: 'checkbox', checkbox: p.removed }, Row: { type: 'rich_text', rich_text: [{ plain_text: p.row.slice(0, 2000) }, ...(p.row.length > 2000 ? [{ plain_text: p.row.slice(2000) }] : [])] } } }));
      return { results, has_more: false, next_cursor: null } as T;
    }
    const row = (b.properties.Row.rich_text as Array<{ text: { content: string } }>).map((t) => t.text.content).join('');
    if (method === 'PATCH') {
      const id = path.split('/').pop()!;
      const p = this.pages.get(id)!;
      this.pages.set(id, { ...p, from: b.properties.From.select.name, removed: b.properties.Removed.checkbox, row, edited: new Date((this.clock += 60_000)).toISOString() });
      return {} as T;
    }
    const key = (b.properties.Key.title as Array<{ text: { content: string } }>)[0]!.text.content;
    const id = `p${this.next++}`;
    this.pages.set(id, { key, from: b.properties.From.select.name, removed: false, row, edited: new Date((this.clock += 60_000)).toISOString() });
    return { id } as T;
  }
}

let os: LifeOSContext;
let notion: FakeNotion;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule, projectsModule, placesModule, travelModule], registry: new Registry() });
  notion = new FakeNotion();
  notion.put('meta/trip', { travellers: ['Asha', 'Ben'], start: '2026-12-17', end: '2026-12-24', fx: { JPY: 0.59 } });
  notion.put('places/tokyo', { name: 'Tokyo', jp: '東京', kind: 'stop', order: 1, color: 'green' });
  notion.put('places/kawa', { name: 'Kawaguchiko', jp: '河口湖', kind: 'stop', order: 2, color: 'teal' });
  notion.put('bookings/s1', { kind: 'stay', status: 'Confirmed', title: 'Inn A', placeId: 'tokyo', start: '2026-12-18', end: '2026-12-22', total: 40000, outstanding: 36000, currency: 'JPY' });
  notion.put('transport/j1', { mode: 'Bus', status: 'Suggested', date: '2026-12-22', from: 'Tokyo', fromId: 'tokyo', to: 'Kawaguchiko', toId: 'kawa', bookNote: 'Seats open 22 Nov.' });
  notion.put('checklist/c1', { text: 'Apply for the visa', group: 'Documents', due: '2026-11-25', done: false });
  notion.put('checklist/c2', { text: 'Buy a power bank', group: 'Packing', done: false });
});
afterEach(() => os.db.close());

const run = () => syncTripApp(os, notion, LINK, notion.clock + 30_000);
const task = (title: string) => os.records.query<Record<string, unknown>>('task', {}, { limit: 100 }).find((t) => t.title === title);

describe('the trip app and LifeOS in step through Notion', () => {
  it('reads every row the first time and files the trip, then only what the app changed', async () => {
    const r = await run();
    expect(r).toMatchObject({ pulled: 7, filed: true });
    expect(os.records.query('trip', {}, { limit: 5 })).toHaveLength(1);
    expect(task('Apply for the visa')?.status).not.toBe('done');
    // The app ticks the visa and adds a note: only those come in.
    notion.put('checklist/c1', { text: 'Apply for the visa', group: 'Documents', due: '2026-11-25', done: true });
    notion.put('checklist/c3', { text: 'Get yen', group: 'Money', done: false });
    expect(await run()).toMatchObject({ pulled: 2 });
    expect(task('Apply for the visa')?.status).toBe('done');
    expect(task('Get yen')).toBeTruthy();
    // Removed in the app: removed here.
    notion.remove('checklist/c2');
    expect(await run()).toMatchObject({ removed: 1 });
    expect(task('Buy a power bank')).toBeUndefined();
  });

  it('sends back a tick, a booked leg and a spend logged here, From lifeos, and never files them twice', async () => {
    await run();
    const t = task('Buy a power bank')!;
    os.records.setStatus(t.id, 'done', 'user');
    const leg = os.records.query<TravelEvent>('event', {}, { limit: 50 }).find((e) => e.data.kind === 'journey')!;
    setTicketBooked(os, { src: 'journey', id: leg.id }, true);
    const trip = os.records.query('trip', {}, { limit: 1 })[0]!;
    makeBill(os, 'Ramen', { amount: 3000, currency: 'JPY', date: '2026-12-19', category: 'food', split: { payers: { me: 3000 }, method: 'equal', shares: { me: 1 } }, tripId: trip.id });
    const r = await run();
    expect(r.pushed).toBe(3);
    expect(notion.rowOf('checklist/c2')).toMatchObject({ from: 'lifeos', row: { done: true, text: 'Buy a power bank' } });
    expect(notion.rowOf('transport/j1')).toMatchObject({ from: 'lifeos', row: { booked: true, status: 'Booked', prevStatus: 'Suggested' } });
    const key = Object.keys(tripAppState(os, LINK).mirror).find((k) => k.startsWith('expenses/lifeos-'))!;
    expect(notion.rowOf(key)).toMatchObject({ from: 'lifeos', row: { what: 'Ramen', amount: 3000, currency: 'JPY', category: 'Food', paidBy: 'Asha', payers: { Asha: 3000 } } });
    // Nothing more to send, and the spend is not filed again as the app's.
    expect(await run()).toMatchObject({ pushed: 0 });
    expect(os.records.query('bill', {}, { limit: 50 }).filter((b) => b.title === 'Ramen')).toHaveLength(1);
  });

  it('keeps Japanese and long rows whole', () => {
    const s = 'Kintetsu 近鉄 · ¥2,000 · 🚄 ' + 'x'.repeat(5000);
    expect(b64Utf8(utf8B64(s))).toBe(s);
  });
});
