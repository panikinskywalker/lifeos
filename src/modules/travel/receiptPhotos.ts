import type { LifeOSContext } from '@core/registry/context';

/** A receipt photo that couldn't be read yet (no internet), kept in the app's own folder until it is read and saved, or removed. */
export interface WaitingReceipt {
  tripId: string;
  uri: string;
  width: number;
  height: number;
}
const KEY = 'travel.receipts.waiting';
const all = (os: LifeOSContext) => os.settings.get<WaitingReceipt[]>(KEY, []);

/** A trip's photos still to be read, the first taken first. */
export const waitingReceipts = (os: LifeOSContext, tripId: string) => all(os).filter((r) => r.tripId === tripId);
export const keepReceipt = (os: LifeOSContext, r: WaitingReceipt) => os.settings.set(KEY, [...all(os).filter((x) => x.uri !== r.uri), r]);
export const dropReceipt = (os: LifeOSContext, uri: string) => os.settings.set(KEY, all(os).filter((x) => x.uri !== uri));
