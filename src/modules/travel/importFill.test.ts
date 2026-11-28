import { describe, expect, it } from 'vitest';
import { fillRows, suggestionText } from './importApp';

/** The trip app's newer pieces (28 Nov): what to fill in on a booking form, and the days it suggests. */
describe('reading the trip app', () => {
  it('reads a booking form as rows, as a list or written out the Python way', () => {
    expect(fillRows([{ k: 'From', v: 'Busta Shinjuku' }, { k: 'Passengers', v: '3 adults' }, { k: '', v: 'x' }])).toEqual([{ k: 'From', v: 'Busta Shinjuku' }, { k: 'Passengers', v: '3 adults' }]);
    expect(fillRows(`[{'k': 'Date', 'v': 'Tue 22 Dec 2026'}, {'k': 'Note', 'v': "you'll need a seat"}]`)).toEqual([{ k: 'Date', v: 'Tue 22 Dec 2026' }, { k: 'Note', v: "you'll need a seat" }]);
    expect(fillRows('[{"k":"Fare","v":"¥2,000"}]')).toEqual([{ k: 'Fare', v: '¥2,000' }]);
    expect(fillRows(undefined)).toBeUndefined();
    expect(fillRows('nothing')).toBeUndefined();
  });

  it('turns a suggested day into plan lines', () => {
    expect(suggestionText({ title: 'Asakusa and Skytree', slots: [{ t: '08:30', what: 'Senso-ji', note: 'opens 6:30' }, { t: '16:00', what: 'Skytree' }], tip: 'An easy first day.' })).toBe('Asakusa and Skytree\n08:30  Senso-ji · opens 6:30\n16:00  Skytree\nAn easy first day.');
    expect(suggestionText(null)).toBeUndefined();
  });
});
