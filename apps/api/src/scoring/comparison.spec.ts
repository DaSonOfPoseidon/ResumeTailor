import { randomUUID } from 'node:crypto';
import type { Requirement } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { assessedItems, fitInput } from './comparison.js';

const now = new Date('2026-12-22T00:00:00Z');
const fact = (payload: object, containerId: string | null = null): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId,
  payload: { schemaVersion: 1, ...payload } as ApprovedFact['payload'],
});
const school = { kind: 'education', institution: 'Example College', credential: 'BSc' };
const degree = (start: string | null, end: string | null) =>
  fact({ ...school, field: null, period: { start, end } }, 'school');
const item: Requirement = {
  id: randomUUID(),
  kind: 'degree',
  term: 'BSc',
  importance: 'required',
  hard: false,
  minYears: null,
  sourceQuotes: ['a BSc'],
};
// as the prompt holds them: JSON leaves out what is undefined
const shown = (facts: ApprovedFact[]) =>
  fitInput([item], facts, now).facts.map(
    ({ payload }) => JSON.parse(JSON.stringify(payload)) as object,
  );
const plain = { schemaVersion: 1, ...school, field: null };

describe('fitInput', () => {
  it('gives short names to the requirements, the facts and what holds them', () => {
    const claim = fact({ kind: 'skill_claim', skill: 'Go', detail: null });
    expect(fitInput([item], [claim, degree(null, null)], now)).toMatchObject({
      requirements: [{ ref: 'R1', kind: 'degree', term: 'BSc', sourceQuotes: ['a BSc'] }],
      facts: [
        { ref: 'F1', group: null },
        { ref: 'F2', group: 'G2' },
      ],
    });
  });

  // a model does not know today's date, so it is told what a date means and not left to judge it
  it.each([
    ['its single date this month', '2026-12', null, '2026-12'],
    ['its single date last year', null, '2025', '2025'],
    ['an end that is behind', '2018-09', '2022-05', '2022-05'],
  ])('shows a degree with %s as completed, with its graduation', (_, start, end, graduated) => {
    expect(shown([degree(start, end)])).toEqual([{ ...plain, degree: 'completed', graduated }]);
  });

  it.each([
    ['its single date next month, stored as a start', '2027-01', null, '2027-01'],
    ['its single date next month', null, '2027-01', '2027-01'],
    ['an end that is ahead', '2022-08', '2027-05', '2027-05'],
  ])('shows a degree with %s as not finished yet', (_, start, end, expected) => {
    expect(shown([degree(start, end)])).toEqual([
      { ...plain, degree: 'not finished yet', expected },
    ]);
  });

  it('shows a study that goes on as not finished yet, with no date for its end', () => {
    expect(shown([degree('2024-09', 'present')])).toEqual([
      { ...plain, degree: 'not finished yet' },
    ]);
  });

  it.each([
    ['is over', '2018', '2020', { study: 'ended', ended: '2020' }],
    ['goes on', '2024-09', 'present', { study: 'not finished yet' }],
    [
      'has its single date ahead',
      '2027-01',
      null,
      { study: 'not finished yet', expected: '2027-01' },
    ],
  ])('calls a study that names no degree no degree, when it %s', (_, start, end, state) => {
    const studied = { ...school, credential: null, field: 'Computing' };
    const attended = fact({ ...studied, period: { start, end } }, 'school');
    expect(shown([attended])).toStrictEqual([{ schemaVersion: 1, ...studied, ...state }]);
  });

  it('leaves an education without dates as it is', () => {
    expect(shown([degree(null, null)])).toEqual([{ ...plain, period: { start: null, end: null } }]);
  });
});

describe('assessedItems', () => {
  const facts = [degree(null, null)];
  const said = (requirement: string, evidence: string[]) => ({
    requirement,
    status: 'met' as const,
    evidence,
    reason: 'Shown',
  });

  it('reads the names back, once each, and leaves out what names nothing', () => {
    const output = {
      items: [said('R1', ['F1', 'F9', 'R1']), said('R1', []), said('R2', ['F1'])],
    };
    expect(assessedItems(output, [item], facts)).toEqual([
      {
        itemId: item.id,
        status: 'met',
        evidence: [facts[0]!.revisionId],
        reason: 'Shown',
        by: 'model',
      },
    ]);
  });
});
