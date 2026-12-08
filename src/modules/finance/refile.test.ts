import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { refileUntrusted } from '@core/filing/messages';
import { crmModule } from '@modules/crm';
import { financeModule } from '@modules/finance';

/** A text set aside because its sender was not known as a bank is filed once the sender is (Scapia's card, 8 Dec). */

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule], registry: new Registry() });
});
afterEach(() => os.db.close());

describe('texts set aside from a sender not yet known', () => {
  it('are filed when the sender now reads as a bank, once', () => {
    const at = Date.now() - 86_400_000;
    const body = 'Hi! Your txn of ₹35,603.07 at Booking on your Scapia Federal Visa credit card was successful. Not you? Go to Scapia support on the app.- Federal Bank';
    os.db.run(`INSERT INTO ingest_queue(id,source,package,received_at,raw_title,raw_text,status,error,created_at,updated_at) VALUES ('q1','sms','AX-FEDSCP-S',?,NULL,?,'dismissed','sender not trusted',?,?)`, [at, body, at, at]);
    expect(refileUntrusted(os)).toBe(1);
    const tx = os.records.query<{ amount: number; kind: string }>('transaction', {}, { limit: 5 });
    expect(tx.map((t) => [t.data.amount, t.data.kind])).toEqual([[35603.07, 'expense']]);
    expect(refileUntrusted(os)).toBe(0);
  });
});
