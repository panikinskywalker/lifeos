import type { DatabaseAdapter } from './adapter';

/**
 * Reads kept until the next write. Working out a trip's money asks for the same
 * bills and bookings dozens of times in one go; they are read once, and the
 * first write of any kind forgets them all.
 */
const kept = new WeakMap<DatabaseAdapter, Map<string, unknown>>();

/** The same database, forgetting what was kept on every write (a rolled-back one too). */
export function forgetOnWrite(db: DatabaseAdapter): DatabaseAdapter {
  const map = new Map<string, unknown>();
  const writing = <A extends unknown[], R>(fn: (...a: A) => R) => (...a: A): R => {
    try {
      return fn(...a);
    } finally {
      map.clear();
    }
  };
  const out: DatabaseAdapter = { ...db, run: writing(db.run), exec: writing(db.exec), transaction: writing(db.transaction) as DatabaseAdapter['transaction'] };
  kept.set(out, map);
  return out;
}

/** The list `read` gives, kept under `key` until the next write. A new array each time, so it can be sorted in place. */
export function keepList<T>(db: DatabaseAdapter, key: string, read: () => T[]): T[] {
  const map = kept.get(db);
  if (!map) return read();
  if (!map.has(key)) map.set(key, read());
  return [...(map.get(key) as T[])];
}
