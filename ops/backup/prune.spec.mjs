import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { selectKeep } from './prune.mjs';

const DAY_MS = 24 * 3_600_000;
const NOW = new Date('2026-12-18T04:00:00Z');

const stampOf = (date) => date.toISOString().replace(/[-:]|\.\d+/g, '');
const pair = (stamp) => [`rt-${stamp}.dump.age`, `rt-${stamp}.manifest.json.age`];
const stampsIn = (names) => [...new Set([...names].map((name) => name.split('.')[0].slice(3)))];

// one backup a night at 03:15 UTC, newest first
const nights = (count) =>
  Array.from({ length: count }, (_, i) =>
    stampOf(new Date(Date.parse('2026-12-18T03:15:00Z') - i * DAY_MS)),
  );

describe('selectKeep', () => {
  it('keeps 7 daily, 8 weekly, 12 monthly and nothing else', () => {
    const kept = stampsIn(selectKeep(nights(400).flatMap(pair), NOW))
      .sort()
      .reverse();

    const daily = nights(7);
    // the Sundays that end the seven ISO weeks before this one
    const weekly = ['1213', '1206', '1129', '1122', '1115', '1108', '1101'];
    // the last days of the eleven months before this one
    const monthly = ['20261130', '20261031', '20260930', '20260831', '20260731', '20260630'].concat(
      ['20260531', '20260430', '20260331', '20260228', '20260131'],
    );
    const expected = [
      ...new Set([
        ...daily,
        ...weekly.map((day) => `2026${day}T031500Z`),
        ...monthly.map((day) => `${day}T031500Z`),
      ]),
    ];
    expect(kept).toEqual(expected.sort().reverse());
  });

  it('keeps dump and manifest of the same timestamp together', () => {
    const names = nights(60).flatMap(pair);
    const kept = selectKeep(names, NOW);

    for (const stamp of stampsIn(kept)) {
      expect(pair(stamp).every((name) => kept.has(name))).toBe(true);
    }
    expect(kept.size).toBeLessThan(names.length);
  });

  it('keeps the newest of several backups of one day', () => {
    const names = ['20261218T031500Z', '20261218T020000Z', '20261218T011500Z'].flatMap(pair);

    expect(stampsIn(selectKeep(names, NOW))).toEqual(['20261218T031500Z']);
  });

  it('a dump without its manifest never pushes out a complete backup, and is left alone', () => {
    const lone = 'rt-20261218T031500Z.dump.age';
    const complete = pair('20261218T020000Z');

    expect([...selectKeep([lone, ...complete], NOW)].sort()).toEqual([lone, ...complete].sort());
  });

  it('counts weeks across a year boundary', () => {
    const names = [
      '20261228T031500Z',
      '20261231T031500Z',
      '20270103T031500Z',
      '20270104T031500Z',
      '20270131T031500Z',
    ].flatMap(pair);
    // Dec 28 to Jan 3 is one ISO week, and Jan 4 starts the next. Dec 31 stays as December's newest.
    const kept = stampsIn(selectKeep(names, new Date('2027-02-01T00:00:00Z')));
    expect(kept.sort()).toEqual([
      '20261231T031500Z',
      '20270103T031500Z',
      '20270104T031500Z',
      '20270131T031500Z',
    ]);
  });
});

describe('the command', () => {
  const run = (names) =>
    execFileSync('node', [fileURLToPath(new URL('./prune.mjs', import.meta.url))], {
      input: names.join('\n'),
      encoding: 'utf8',
    });

  it('prints only backups to delete, never a name it does not know', () => {
    const old = pair('20200101T031500Z');
    const recent = pair(stampOf(new Date()));

    const out = run([...old, ...recent, 'notes.txt', '.backup.lock', 'rt-x.dump.age.partial', '']);

    expect(out.trim().split('\n').sort()).toEqual([...old].sort());
  });

  it('prints nothing for an empty folder', () => {
    expect(run([])).toBe('');
  });
});
