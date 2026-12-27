import { callsFor, type Line, pairKey } from './lines.js';

let made = 0;
const line = (containerId: string, source: string, text = 'Did sample work'): Line => {
  made += 1;
  return {
    factId: `f${made}`,
    basedOnRevisionId: `r${made}`,
    revisionId: `r${made}`,
    containerId,
    source,
    text,
    inUse: true,
    payload: {} as Line['payload'],
  };
};
const sizes = (calls: ReturnType<typeof callsFor>) =>
  calls.map(({ first, second }) => [first.length, second.length]);
const none = () => false;

describe('pairKey', () => {
  it('is one for two ids in either order', () => {
    expect(pairKey('b', 'a')).toBe(pairKey('a', 'b'));
    expect(pairKey('a', 'b')).not.toBe(pairKey('a', 'c'));
  });
});

describe('callsFor', () => {
  it('compares only the lines of one job or project that come from two places', () => {
    const lines = [line('one', 'x'), line('one', 'x'), line('two', 'y'), line('two', 'z')];

    expect(callsFor(lines, none)).toEqual([{ first: [lines[2]], second: [lines[3]] }]);
  });

  it('asks again only about the lines that have a pair left', () => {
    const [old, done, open] = [line('one', 'x'), line('one', 'y'), line('one', 'y')];

    expect(callsFor([old, done, open], (_, second) => second === done)).toEqual([
      { first: [old], second: [open] },
    ]);
    expect(callsFor([old, done, open], () => true)).toEqual([]);
  });

  it('keeps the text of one call within what a local model reads', () => {
    const long = 'x'.repeat(1_000);
    const lines = [
      ...Array.from({ length: 25 }, () => line('one', 'x', long)),
      ...Array.from({ length: 2 }, () => line('one', 'y', long)),
    ];

    // 12 lines of 1,000 characters are the most of a first list
    expect(sizes(callsFor(lines, none))).toEqual([
      [12, 2],
      [12, 2],
      [1, 2],
    ]);
  });
});
