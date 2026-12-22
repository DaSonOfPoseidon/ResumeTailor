import { randomUUID } from 'node:crypto';
import type { ItemAssessment, PostingAnalysis, Requirement } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { settleItems } from './settle.js';

const now = new Date('2026-12-22T00:00:00Z');
const fact = (payload: object, containerId: string | null = null): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId,
  payload: { schemaVersion: 1, ...payload } as ApprovedFact['payload'],
});
const goWork = fact(
  { kind: 'accomplishment', text: 'Built it', skills: ['Go'], period: null, metrics: [] },
  'job',
);
const job = fact(
  {
    kind: 'employment',
    employer: 'Example Works',
    title: null,
    location: null,
    period: { start: '2023-01', end: '2025-12' },
  },
  'job',
);
const facts = [job, goWork];

const ITEM = randomUUID();
const posting = (
  minYears: number | null = null,
  term = 'Golang',
  kind: Requirement['kind'] = minYears === null ? 'skill' : 'years',
): PostingAnalysis => ({
  title: null,
  company: null,
  dropped: [],
  groups: [
    {
      id: randomUUID(),
      mode: 'all_of',
      items: [
        {
          id: ITEM,
          kind,
          term,
          importance: 'required',
          hard: false,
          minYears,
          sourceQuotes: ['Go'],
        },
      ],
    },
  ],
});
const says = (status: string, evidence: string[]): ItemAssessment[] => [
  { itemId: ITEM, status: status as 'met', evidence, reason: 'Used Go', by: 'model' },
];
const settle = (
  said: ItemAssessment[],
  {
    minYears = null as number | null,
    term = 'Golang',
    answers = [] as Parameters<typeof settleItems>[2],
  } = {},
) =>
  settleItems(
    posting(minYears, term),
    said,
    answers,
    facts,
    [{ canonical: 'Go', synonyms: ['Golang'] }],
    now,
  )[0]!;

describe('settleItems', () => {
  it('believes the model only with approved evidence', () => {
    expect(settle(says('met', [goWork.revisionId, randomUUID()]))).toMatchObject({
      status: 'met',
      evidence: [goWork.revisionId],
      reason: 'Used Go',
    });
    expect(settle(says('partial', [goWork.revisionId])).status).toBe('partial');
    for (const said of [
      says('met', []),
      says('met', [randomUUID()]),
      says('not_met_confirmed', [goWork.revisionId]),
      [],
    ]) {
      expect(settle(said)).toMatchObject({ status: 'unknown', evidence: [] });
    }
  });

  it.each([
    ['eligibility', { kind: 'eligibility', topic: 'work_authorization', statement: 'US citizen' }],
    [
      'degree',
      {
        kind: 'education',
        institution: null,
        credential: 'BSc',
        field: null,
        period: { start: null, end: null },
      },
    ],
    [
      'certification',
      { kind: 'certification', name: 'CPA', issuer: null, issued: null, expires: null },
    ],
  ] as const)(
    'takes only a fact of the right kind for a requirement of kind %s',
    (kind, payload) => {
      const right = fact(payload);
      const statusWith = (revisionId: string) =>
        settleItems(
          posting(null, 'x', kind),
          says('met', [revisionId]),
          [],
          [...facts, right],
          [],
          now,
        )[0]!.status;
      expect(statusWith(right.revisionId)).toBe('met');
      expect(statusWith(job.revisionId)).toBe('unknown');
    },
  );

  it('counts the years itself, and never takes a shortfall for a no', () => {
    expect(settle([], { minYears: 3 })).toMatchObject({
      status: 'met',
      by: 'code',
      evidence: [goWork.revisionId],
    });
    // a job that the model named without calling it evidence
    expect(settle(says('unknown', [job.revisionId]), { minYears: 1, term: 'Nursing' }).status).toBe(
      'unknown',
    );
    const short = settle(says('met', [job.revisionId]), { minYears: 3.5 });
    expect(short.status).toBe('unknown');
    expect(short.reason).toBe(
      'Your dated facts show 3 years in jobs. The posting asks for 3 years and 6 months.',
    );
  });

  it('puts the answer of the user first, once its fact is approved', () => {
    const answer = (value: 'met' | 'partial' | 'not_met', factId: string | null) => ({
      answers: [{ itemId: ITEM, answer: value, factId }],
    });
    const said = says('met', [goWork.revisionId]);
    expect(settle(said, answer('not_met', null))).toMatchObject({
      status: 'not_met_confirmed',
      by: 'user',
    });
    expect(settle([], answer('partial', job.factId))).toMatchObject({
      status: 'partial',
      evidence: [job.revisionId],
    });
    expect(settle([], answer('met', randomUUID())).status).toBe('unknown');
  });
});
