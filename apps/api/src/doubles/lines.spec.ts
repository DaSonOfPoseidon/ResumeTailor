import { z } from 'zod';
import { estimateTokens } from '../llm/budget.js';
import { findDoublesTask } from '../llm/tasks/find-doubles.js';
import { callsFor, type Line, pairKey } from './lines.js';

let made = 0;
const line = (containerId: string, source: string, text = 'Did sample work'): Line => {
  made += 1;
  return {
    factId: `f${made}`,
    basedOnRevisionId: `r${made}`,
    shownRevisionId: `r${made}`,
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

  it.each([
    [
      'plain',
      'x',
      [
        [11, 2],
        [11, 2],
        [3, 2],
      ],
    ],
    [
      'of one token a character',
      'あ',
      [
        [4, 2],
        [4, 2],
        [4, 2],
        [4, 2],
        [4, 2],
        [4, 2],
        [1, 2],
      ],
    ],
  ])('keeps a call with lines %s within what a local model reads', (_, char, expected) => {
    const long = char.repeat(1_000);
    const lines = [
      ...Array.from({ length: 25 }, () => line('one', 'x', long)),
      ...Array.from({ length: 2 }, () => line('one', 'y', long)),
    ];

    expect(sizes(callsFor(lines, none))).toEqual(expected);
  });

  it('fits the context that the README gives a local model, with the longest lines there are', () => {
    for (const char of ['x', 'あ']) {
      const long = char.repeat(1_000);
      const lines = [
        ...Array.from({ length: 40 }, () => line('one', 'x', long)),
        ...Array.from({ length: 40 }, () => line('one', 'y', long)),
      ];
      for (const { first, second } of callsFor(lines, none)) {
        const prompt = findDoublesTask.buildPrompt({
          first: first.map(({ text }) => text),
          second: second.map(({ text }) => text),
        });
        const schema = JSON.stringify(z.toJSONSchema(findDoublesTask.schema));
        // 16,384 tokens of context, of which 7,000 are for the reply
        expect(estimateTokens(findDoublesTask.system + prompt + schema)).toBeLessThan(9_384);
      }
    }
  });
});
