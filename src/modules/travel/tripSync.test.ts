import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { crmModule } from '../crm';
import { financeModule } from '../finance';
import { projectsModule } from '../projects';
import { placesModule } from '../places';
import { fromB64, syncTripApp, toB64, travelModule, tripSyncState, TRIP_SYNC } from '.';

/**
 * The Japan app and LifeOS in step through Notion (MODEL.md layer 2): a fake
 * Notion holding the app's rows, one page per row, the Row as base64 JSON.
 */

interface Page {
  id: string;
  last_edited_time: string;
  properties: Record<string, unknown>;
}
let os: LifeOSContext;
let pages: Page[];
let clock: number;
const tick = () => new Date((clock += 60_000)).toISOString();

const rt = (s: string) => [{ plain_text: s, text: { content: s } }];
/** The app writes a row, as its page does through the Notion connector. */
function appWrites(key: string, row: Record<string, unknown> | null, updated = tick()) {
  const props = { Key: { title: rt(key) }, Collection: { select: { name: key.split('/')[0] } }, From: { select: { name: 'app' } }, Updated: { rich_text: rt(updated) }, Removed: { checkbox: !row }, Row: { rich_text: row ? rt(toB64(JSON.stringify(row))) : [] } };
  const had = pages.find((p) => (p.properties.Key as { title: Array<{ plain_text: string }> }).title[0]!.plain_text === key);
  if (had) Object.assign(had, { properties: props, last_edited_time: tick() });
  else pages.push({ id: `p${pages.length + 1}`, properties: props, last_edited_time: tick() });
}
const plain = (v: unknown) => ((v as { title?: Array<{ text: { content: string } }>; rich_text?: Array<{ text: { content: string } }> }).title ?? (v as { rich_text: Array<{ text: { content: string } }> }).rich_text).map((x) => x.text.content).join('');
/** What LifeOS sent: the rows on pages it wrote. */
const sentRows = () => pages.filter((p) => (p.properties.From as { select: { name: string } }).select.name === 'lifeos').map((p) => ({ key: plain(p.properties.Key), removed: (p.properties.Removed as { checkbox: boolean }).checkbox, row: plain(p.properties.Row) ? (JSON.parse(fromB64(plain(p.properties.Row))) as Record<string, unknown>) : null }));

const fakeFetch = (async (url: string, init: { method: string; body?: string }) => {
  const path = url.replace('https://api.notion.com/v1', '');
  const body = init.body ? JSON.parse(init.body) : {};
  const ok = (j: unknown) => ({ ok: true, status: 200, json: async () => j });
  if (init.method === 'POST' && path === `/data_sources/${TRIP_SYNC.dataSource}/query`) {
    const since = body.filter?.last_edited_time?.on_or_after;
    return ok({ results: pages.filter((p) => !since || p.last_edited_time >= since), has_more: false });
  }
  if (init.method === 'POST' && path === '/pages') {
    const p = { id: `p${pages.length + 1}`, properties: body.properties, last_edited_time: tick() };
    pages.push(p);
    return ok(p);
  }
  const m = /^\/pages\/(.+)$/.exec(path);
  if (init.method === 'PATCH' && m) {
    const p = pages.find((x) => x.id === m[1])!;
    Object.assign(p, { properties: body.properties, last_edited_time: tick() });
    return ok(p);
  }
  return { ok: false, status: 404, json: async () => ({ message: 'not found' }) };
}) as unknown as typeof fetch;
const sync = () => syncTripApp(os, { token: 't', fetch: fakeFetch });

const bills = () => os.records.query<{ amount: number }>('bill', {}, { limit: 100 }).map((b) => ({ id: b.id, amount: b.data.amount }));
const tasks = () => os.records.query<{ sourceKey?: string }>('task', {}, { limit: 100 });

beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule, projectsModule, placesModule, travelModule], registry: new Registry() });
  pages = [];
  clock = Date.parse('2026-12-10T10:00:00Z');
  appWrites('meta/trip', { travellers: ['Rutvij', 'Rushikesh', 'Parth'], start: '2026-12-17', end: '2027-01-07', fx: { JPY: 0.5738 }, budgetPP: 250000 });
  appWrites('places/tokyo', { name: 'Tokyo', kind: 'stop', order: 1 });
  appWrites('expenses/e1', { what: 'Oyado Kien', amount: 61339, currency: 'JPY', inr: 35451, date: '2026-12-08', category: 'Stay', payers: { Rutvij: 61339 }, shares: { Rutvij: 1, Rushikesh: 1, Parth: 1 }, split: 'equal' });
  appWrites('checklist/c1', { text: 'Check the Keio bus time', group: 'To-do', done: false, who: 'Everyone' });
});
afterEach(() => os.db.close());

describe('keeping the trip app and LifeOS in step', () => {
  it('carries any text through base64, accents and Japanese included', () => {
    const s = '{"what":"馬籠 · ¥61,339 **b** _a_ <i>&amp;"}';
    expect(fromB64(toB64(s))).toBe(s);
  });

  it('brings the app’s rows in, then each change made there', async () => {
    const r = await sync();
    expect(r.imported).toBe(true);
    expect(os.records.query('trip', {}, {}).length).toBe(1);
    expect(bills().map((b) => b.amount)).toEqual([61339]);
    expect(tasks().length).toBe(1);
    expect(sentRows()).toEqual([]);

    appWrites('expenses/e1', { what: 'Oyado Kien', amount: 60000, currency: 'JPY', inr: 34428, date: '2026-12-08', category: 'Stay', payers: { Rutvij: 60000 }, shares: { Rutvij: 1, Rushikesh: 1, Parth: 1 }, split: 'equal' });
    appWrites('expenses/e2', { what: 'Ramen', amount: 3000, currency: 'JPY', date: '2026-12-18', category: 'Food', payers: { Parth: 3000 }, shares: { Rutvij: 1, Parth: 1 }, split: 'equal' });
    await sync();
    expect(bills().map((b) => b.amount).sort()).toEqual([3000, 60000]);
    // Nothing changed here, so nothing goes back.
    expect(sentRows()).toEqual([]);
  });

  it('sends a Bill made here, a ticked checklist item, and a Bill deleted here', async () => {
    await sync();
    const trip = os.records.query('trip', {}, {})[0]!;
    const rushikesh = os.records.query('person', {}, {}).find((p) => p.title === 'Rushikesh')!;
    await sync(); // the sync is now under way: what happens here from now on goes there
    os.records.create({ object: 'bill', title: 'Suica top-up', data: { kind: 'spend', amount: 2000, currency: 'JPY', date: '2026-12-18', category: 'transport', split: { payers: { me: 2000 }, method: 'equal', shares: { me: 1, [rushikesh.id]: 1 } }, tripId: trip.id } }, 'user');
    const check = tasks()[0]!;
    os.records.update(check.id, { status: 'done' }, 'user');
    await sync();
    const sent = sentRows();
    const suica = sent.find((s) => s.row?.what === 'Suica top-up')!;
    expect(suica.key).toMatch(/^expenses\/[a-z0-9]{20}$/);
    expect(suica.row).toMatchObject({ amount: 2000, currency: 'JPY', category: 'Transport', payers: { Rutvij: 2000 }, shares: { Rutvij: 1, Rushikesh: 1 }, paidBy: 'Rutvij' });
    expect(sent.find((s) => s.key === 'checklist/c1')!.row).toMatchObject({ text: 'Check the Keio bus time', done: true });
    // Filed once: the Bill made here is that row's now, not a second Bill.
    expect(bills().length).toBe(2);

    const oyado = bills().find((b) => b.amount === 61339)!;
    os.records.delete(oyado.id, 'user');
    await sync();
    expect(sentRows().find((s) => s.key === 'expenses/e1')).toMatchObject({ removed: true, row: null });
    // And it stays deleted.
    await sync();
    expect(bills().some((b) => b.amount === 61339)).toBe(false);
  });

  it('removes what was removed there; the newer edit wins when both changed one row', async () => {
    await sync();
    await sync();
    appWrites('checklist/c1', null);
    await sync();
    expect(tasks().length).toBe(0);

    const oyado = bills()[0]!;
    os.records.update(oyado.id, { data: { amount: 61000 } }, 'user');
    appWrites('expenses/e1', { what: 'Oyado Kien', amount: 59000, currency: 'JPY', date: '2026-12-08', category: 'Stay', payers: { Rutvij: 59000 }, shares: { Rutvij: 1, Rushikesh: 1, Parth: 1 }, split: 'equal' }, '2099-01-01T00:00:00.000Z');
    await sync();
    expect(bills()[0]!.amount).toBe(59000);
    expect(tripSyncState(os).error).toBeUndefined();
  });
});
