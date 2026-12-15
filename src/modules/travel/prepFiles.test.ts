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
import { assetsModule } from '../assets';
import { documentsModule } from '../documents';
import { addPaperToTrip, appNames, papersInFiles, tripPapers, travelModule, type TripData } from '.';

/** Docs: papers already in your files that match the trip (made-up trip and files). */

let os: LifeOSContext;
beforeEach(async () => {
  bus.clear();
  os = await createLifeOS({ db: createBetterSqliteAdapter(':memory:'), modules: [crmModule, financeModule, projectsModule, placesModule, assetsModule, documentsModule, travelModule], registry: new Registry() });
});
afterEach(() => os.db.close());

const file = (name: string) => ({ uri: `content://x/${name}`, name, mime: 'application/pdf', size: 1, modified: 0, folder: 'content://x', path: '' });

describe('papers in your files', () => {
  it('finds a flight, a stay, a visa and a passport for the trip; adds one with an Undo', () => {
    const trip = os.records.create<TripData>({ object: 'trip', data: { destination: 'Testland', startDate: '2027-03-10', endDate: '2027-03-15' } as TripData, status: 'planning' }, 'user');
    const fl = os.records.create({ object: 'event', title: 'Flight AAA → BBB', data: { kind: 'flight', startAt: new Date('2027-03-10T09:00:00').getTime(), flightNo: 'ZZ123' } }, 'user');
    os.links.link(fl.id, trip.id, 'part_of');
    const st = os.records.create({ object: 'event', title: 'Stay · Hotel Lantern', data: { kind: 'stay', startAt: new Date('2027-03-10T15:00:00').getTime() } }, 'user');
    os.links.link(st.id, trip.id, 'part_of');
    os.records.create({ object: 'document', title: 'E-ticket', data: { kind: 'ticket', file: file('eticket-ZZ 123.pdf') } }, 'user');
    os.records.create({ object: 'document', title: 'Booking', data: { kind: 'other', file: file('booking.pdf'), text: 'Your stay at Hotel Lantern is confirmed' } }, 'user');
    os.records.create({ object: 'document', title: 'Testland visa', data: { kind: 'other', file: file('visa.pdf') } }, 'user');
    os.records.create({ object: 'document', title: 'Passport', data: { kind: 'id', expiresOn: '2030-01-01', file: file('passport.pdf') } }, 'user');
    os.records.create({ object: 'document', title: 'Old passport', data: { kind: 'id', expiresOn: '2026-01-01', file: file('old.pdf') } }, 'user');
    os.records.create({ object: 'document', title: 'Electricity bill', data: { kind: 'receipt', file: file('bill.pdf') } }, 'user');
    const t = os.records.get<TripData>(trip.id)!;
    const found = papersInFiles(os, t);
    expect(found.map((m) => [m.title, m.why])).toEqual([
      ['E-ticket', 'flight ZZ123'],
      ['Booking', 'stay at Hotel Lantern'],
      ['Testland visa', 'visa · Testland'],
      ['Passport', 'passport, valid to 1 Jan 2030'],
    ]);
    const undo = addPaperToTrip(os, found[0]!.id, trip.id, found[0]!.eventId);
    expect(tripPapers(os, t).some((p) => p.id === found[0]!.id && p.file)).toBe(true);
    expect(papersInFiles(os, t)).toHaveLength(3);
    undo();
    expect(papersInFiles(os, t)).toHaveLength(4);
  });

  it('reads app names from a download’s notes', () => {
    expect(appNames('Google Maps, Google Translate and Navitime (trains).\nMore later')).toEqual(['Google Maps', 'Google Translate', 'Navitime']);
    expect(appNames(undefined)).toEqual([]);
  });
});
