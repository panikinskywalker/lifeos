import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBetterSqliteAdapter } from '@core/db/betterSqliteAdapter';
import { createLifeOS } from '@core/lifeos';
import { Registry } from '@core/registry/registry';
import type { LifeOSContext } from '@core/registry/context';
import { bus } from '@core/events/bus';
import { crmModule } from '@modules/crm';
import { placesModule } from '@modules/places';
import { financeModule } from '@modules/finance';
import { travelModule } from '@modules/travel';

/** Pick or add (docs/DESIGN.md): a picker's "Add “…”" makes a record from just a name. */

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, placesModule, financeModule, travelModule], registry: new Registry() });
});
afterEach(() => os.db.close());

describe('a record from just a name', () => {
  it('makes an organisation, a person and a place, titled by the name', () => {
    for (const object of ['org', 'person', 'place']) {
      const made = os.records.createNamed(object, 'Blue Tokai');
      expect(made, object).not.toBeNull();
      expect(os.records.get(made!.id)?.title).toBe('Blue Tokai');
    }
  });
  it('gives up, making nothing, when the Object needs more than a name', () => {
    const before = os.records.query('transaction').length;
    expect(os.records.createNamed('transaction', 'Coffee')).toBeNull();
    expect(os.records.query('transaction').length).toBe(before);
  });
});
