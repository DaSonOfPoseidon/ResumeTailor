import { randomUUID } from 'node:crypto';
import type { Period } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { monthsBackedBy, monthsOfExperience, namingWork } from './experience.js';

const now = new Date('2026-12-22T00:00:00Z');
const job = (containerId: string, start: string | null, end: string | null): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId,
  payload: {
    kind: 'employment',
    schemaVersion: 1,
    employer: 'Example Works',
    title: null,
    location: null,
    period: { start, end },
  },
});
const work = (
  containerId: string | null,
  skill: string,
  period: Period | null = null,
): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId,
  payload: {
    kind: 'accomplishment',
    schemaVersion: 1,
    text: 'Did it',
    use: 'free',
    action: 'did',
    object: 'it',
    method: null,
    context: null,
    skills: [skill],
    period,
    metrics: [],
  },
});

const project = (containerId: string, start: string | null, end: string | null): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId,
  payload: {
    kind: 'project',
    schemaVersion: 1,
    name: 'Sample Tool',
    period: { start, end },
    url: null,
  },
});

describe('monthsOfExperience', () => {
  it('counts each month of overlapping jobs once, up to now', () => {
    const facts = [
      job('a', '2024-01', '2025-12'),
      job('b', '2025-07', 'present'),
      job('c', '2010-01', '2015-12'),
      work('a', 'Go'),
      work('a', 'Go'),
      work('b', 'golang'),
      work('c', 'Java'),
    ];
    const found = monthsOfExperience(facts, 'GO', now, [{ canonical: 'Go', synonyms: ['Golang'] }]);
    expect(found).toMatchObject({ professional: 36, total: 36 });
    expect(found.evidence).toHaveLength(3);
  });

  it.each([
    // December 2020 to January 2022
    ['2020', '2022', 14],
    ['2020', '2020', 0],
    ['2020-03', '2020-05', 3],
    ['2026-11', '2030-01', 2],
    ['2020-01', null, 0],
    [null, 'present', 0],
  ])('counts %s to %s as %d months', (start, end, months) => {
    const facts = [job('a', start, end), work('a', 'Go')];
    expect(monthsOfExperience(facts, 'Go', now).total).toBe(months);
  });

  it('takes the dates of the work itself over those of its job, and keeps projects apart', () => {
    const facts = [
      job('a', '2015-01', 'present'),
      work('a', 'Go', { start: '2020-01', end: '2020-06' }),
      work('project', 'Go', { start: '2020-06', end: '2020-08' }),
      work('project', 'Go'),
      work('a', 'Go', { start: '2021-01', end: null }),
    ];
    const found = monthsOfExperience(facts, 'Go', now);
    expect(found).toMatchObject({ professional: 6, total: 8 });
    expect(found.evidence).toHaveLength(2);
  });

  it('takes the dates of a project for its undated work, and never as time in a job', () => {
    const facts = [
      project('p', '2020-01', '2020-12'),
      project('q', '2022-01', '2022-03'),
      work('p', 'Go'),
      // its own dates come first
      work('q', 'Go', { start: '2022-01', end: '2022-01' }),
    ];
    const found = monthsOfExperience(facts, 'Go', now);
    expect(found).toMatchObject({ professional: 0, total: 13 });
    expect(found.evidence).toEqual([facts[2]!.revisionId, facts[3]!.revisionId]);
  });

  it.each([
    // December 2020 to January 2022
    ['2020', '2022', 14],
    ['2026-11', 'present', 2],
    // not started yet, or with an end that isn't stated
    ['2027', 'present', 0],
    ['2020-01', null, 0],
    [null, null, 0],
  ])('gives the work of a project from %s to %s %d months', (start, end, months) => {
    const facts = [project('p', start, end), work('p', 'Go')];
    expect(monthsOfExperience(facts, 'Go', now)).toMatchObject({ professional: 0, total: months });
  });

  it('gives a project’s dates to nothing outside it, and counts none for the project itself', () => {
    const facts = [
      project('p', '2020-01', '2020-12'),
      job('a', null, null),
      work('a', 'Go'),
      work(null, 'Go'),
      work('other', 'Go'),
    ];
    expect(monthsOfExperience(facts, 'Go', now)).toMatchObject({ total: 0, evidence: [] });
    const named = new Set([facts[0]!.revisionId]);
    expect(monthsBackedBy(facts, named, now)).toMatchObject({ total: 0, evidence: [] });
  });

  it('counts whole jobs when they are the evidence', () => {
    const facts = [job('a', '2020-01', '2020-12'), job('b', '2021-01', '2021-12')];
    expect(monthsBackedBy(facts, new Set([facts[0]!.revisionId]), now).professional).toBe(12);
  });
});

describe('namingWork and a name of several words', () => {
  const said = (text: string): ApprovedFact => {
    const fact = work(null, 'Planning');
    return { ...fact, payload: { ...fact.payload, text, skills: [] } as ApprovedFact['payload'] };
  };
  const skills = [{ canonical: 'Machine learning', synonyms: ['ML'] }];

  it.each([
    ['Machine Learning', 'Built machine learning models'],
    ['machine learning', 'Machine Learning for the delivery routes'],
    ['ML', 'Built machine learning models'],
    ['Amazon Web Services', 'Moved it to amazon web services'],
  ])('finds "%s" in any case in "%s"', (term, text) => {
    expect(namingWork([said(text)], term, skills).size).toBe(1);
  });

  // one word may be an ordinary one, so it counts only as it is spelled
  it.each([
    ['Python', 'Fed the python'],
    ['Machine learning', 'Bought a learning machine'],
  ])('does not find "%s" in "%s"', (term, text) => {
    expect(namingWork([said(text)], term, skills).size).toBe(0);
  });
});
