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
const shown = (facts: ApprovedFact[]) =>
  fitInput([item], facts, now).facts.map(({ payload }) => payload);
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

  it('says whether the single date of an education is past or still to come', () => {
    expect(shown([degree('2026-12', null), degree(null, '2027-01'), degree(null, '2025')])).toEqual(
      [
        { ...plain, graduated: '2026-12' },
        { ...plain, expected: '2027-01' },
        { ...plain, graduated: '2025' },
      ],
    );
  });

  it('leaves two dates as they are', () => {
    const period = { start: '2022-08', end: '2027-05' };
    expect(shown([degree(period.start, period.end)])).toEqual([{ ...plain, period }]);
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
