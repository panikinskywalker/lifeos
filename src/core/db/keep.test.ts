import { describe, expect, it, vi } from 'vitest';
import { createBetterSqliteAdapter } from './betterSqliteAdapter';
import { forgetOnWrite, keepList } from './keep';

describe('reads kept until the next write', () => {
  const start = () => {
    const db = forgetOnWrite(createBetterSqliteAdapter(':memory:'));
    db.exec('CREATE TABLE t(n INTEGER)');
    db.run('INSERT INTO t VALUES (1)');
    const read = vi.fn(() => db.all<{ n: number }>('SELECT n FROM t').map((r) => r.n));
    return { db, read, list: () => keepList(db, 't', read) };
  };

  it('reads once, and again after a write', () => {
    const { db, read, list } = start();
    list().push(99);
    expect(list()).toEqual([1]);
    expect(read).toHaveBeenCalledTimes(1);
    db.run('INSERT INTO t VALUES (2)');
    expect(list()).toEqual([1, 2]);
  });

  it('forgets what was read inside a write that was rolled back', () => {
    const { db, list } = start();
    expect(() => db.transaction(() => { db.run('INSERT INTO t VALUES (2)'); expect(list()).toEqual([1, 2]); throw new Error('no'); })).toThrow('no');
    expect(list()).toEqual([1]);
  });
});
