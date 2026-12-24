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
  {
    kind: 'accomplishment',
    text: 'Built it',
    use: 'free',
    action: 'built',
    object: 'it',
    method: null,
    context: null,
    skills: ['Go'],
    period: null,
    metrics: [],
  },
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

  it.each(['skill', 'other', 'degree', 'certification', 'eligibility'] as const)(
    'takes nothing from the fact of a project alone for a requirement of kind %s',
    (kind) => {
      const project = fact(
        { kind: 'project', name: 'Go scheduler', period: { start: '2020', end: null }, url: null },
        'project',
      );
      const [item] = settleItems(
        posting(null, 'Go', kind),
        says('met', [project.revisionId]),
        [],
        [...facts, project],
        [],
        now,
      );
      expect(item).toMatchObject({ status: 'unknown', evidence: [] });
    },
  );

  it('counts the years of a project’s work beside those in jobs, and not as them', () => {
    const project = fact(
      {
        kind: 'project',
        name: 'Sample Tool',
        period: { start: '2020-01', end: '2021-12' },
        url: null,
      },
      'project',
    );
    const built = fact(goWork.payload, 'project');
    const [item] = settleItems(
      posting(4),
      says('partial', [project.revisionId, built.revisionId]),
      [],
      [...facts, project, built],
      [{ canonical: 'Go', synonyms: ['Golang'] }],
      now,
    );
    expect(item).toMatchObject({
      status: 'unknown',
      evidence: [goWork.revisionId, built.revisionId],
      reason:
        'Your dated facts show 3 years in jobs, and 5 years with projects. The posting asks for 4 years.',
    });
  });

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

  it('never counts a requirement that the posting has no quote for', () => {
    for (const minYears of [null, 1]) {
      const analysis = posting(minYears);
      analysis.groups[0]!.items[0]!.sourceQuotes = [];
      for (const answer of [undefined, 'met', 'partial', 'not_met'] as const) {
        const answers = answer ? [{ itemId: ITEM, answer, factId: job.factId }] : [];
        const [item] = settleItems(
          analysis,
          says('met', [goWork.revisionId]),
          answers,
          facts,
          [],
          now,
        );
        expect(item).toMatchObject({ status: 'unknown', evidence: [], by: 'code' });
      }
    }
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

// `now` is December 2026
describe('settleItems and the dates of a fact', () => {
  const certificate = (issued: string | null, expires: string | null) =>
    fact({ kind: 'certification', name: 'CPA', issuer: null, issued, expires });
  const degree = (end: string | null) =>
    fact({
      kind: 'education',
      institution: null,
      credential: 'BSc',
      field: null,
      period: { start: null, end },
    });
  // what the model says about it, and what the user answers with it
  const both = (kind: Requirement['kind'], shown: ApprovedFact) =>
    [
      [says('met', [shown.revisionId]), []],
      [[], [{ itemId: ITEM, answer: 'met' as const, factId: shown.factId }]],
    ].map(
      ([said, answers]) =>
        settleItems(
          posting(null, 'x', kind),
          said as ItemAssessment[],
          answers as Parameters<typeof settleItems>[2],
          [shown],
          [],
          now,
        )[0]!,
    );

  it.each([
    [null, null],
    ['2020', '2027'],
    ['2026', '2026-12'],
    ['2026-12', '2027-01'],
  ])('counts a certification issued %s that expires %s', (issued, expires) => {
    for (const kind of ['certification', 'other'] as const) {
      expect(both(kind, certificate(issued, expires)).map(({ status }) => status)).toEqual([
        'met',
        'met',
      ]);
    }
  });

  it.each([
    [null, '2020'],
    [null, '2026-11'],
    // it could have expired in January
    [null, '2026'],
    ['2027', null],
    ['2027-01', '2030'],
  ])('takes nothing from a certification issued %s that expires %s', (issued, expires) => {
    for (const kind of ['certification', 'other'] as const) {
      for (const item of both(kind, certificate(issued, expires))) {
        expect(item).toMatchObject({ status: 'unknown', evidence: [] });
      }
    }
  });

  it.each([null, '2020', '2026', '2026-12'])('counts a degree that ended %s', (end) => {
    expect(both('degree', degree(end)).map(({ status }) => status)).toEqual(['met', 'met']);
  });

  it.each(['present', '2027', '2027-01'])('counts only a part of a degree that ends %s', (end) => {
    // a model may call "a college graduate" something else than a degree
    for (const kind of ['degree', 'other', 'skill'] as const) {
      for (const item of both(kind, degree(end))) {
        expect(item).toMatchObject({
          status: 'partial',
          reason: 'The degree that shows this is not finished yet.',
        });
      }
    }
  });

  const job = (start: string, end: string) =>
    fact({
      kind: 'employment',
      employer: 'Example Works',
      title: null,
      location: null,
      period: { start, end },
    });

  it.each(['met', 'partial'] as const)(
    'counts the years for a "%s" of the user too, and believes the rest only in part',
    (answer) => {
      const settled = (shown: ApprovedFact) =>
        settleItems(
          posting(10, 'Java'),
          [],
          [{ itemId: ITEM, answer, factId: shown.factId }],
          [shown],
          [],
          now,
        )[0]!;
      const claim = fact({ kind: 'skill_claim', skill: 'Java', detail: null });
      expect(settled(claim)).toMatchObject({
        status: 'partial',
        evidence: [claim.revisionId],
        by: 'user',
        reason:
          'You answered this with a fact. Your dated facts show 0 months in jobs. The posting asks for 10 years.',
      });
      const short = job('2026-01', '2026-06');
      expect(settled(short)).toMatchObject({ status: 'partial', evidence: [short.revisionId] });
      const long = job('2010-01', '2020-12');
      expect(settled(long)).toMatchObject({
        status: 'met',
        evidence: [long.revisionId],
        by: 'code',
      });
    },
  );

  const starting = (start: string) => {
    const period = { start, end: null };
    return [
      [
        'degree',
        fact({ kind: 'education', institution: null, credential: 'BSc', field: null, period }),
      ],
      [
        'skill',
        fact({
          kind: 'employment',
          employer: 'Example Works',
          title: null,
          location: null,
          period,
        }),
      ],
      [
        'skill',
        fact({
          kind: 'accomplishment',
          text: 'x',
          use: 'quote_only',
          action: null,
          object: null,
          method: null,
          context: null,
          skills: [],
          metrics: [],
          period,
        }),
      ],
    ] as const;
  };

  it.each(['2027', '2027-01'])('takes nothing from what starts only %s', (start) => {
    for (const [kind, shown] of starting(start)) {
      for (const item of both(kind, shown)) {
        expect(item).toMatchObject({ status: 'unknown', evidence: [] });
      }
    }
  });

  it.each(['2026', '2026-12'])('counts what started %s', (start) => {
    for (const [kind, shown] of starting(start)) {
      expect(both(kind, shown).map(({ status }) => status)).toEqual(['met', 'met']);
    }
  });

  it('counts a finished degree beside one that is still being earned', () => {
    const [done, open] = [degree('2020'), degree('present')];
    const [item] = settleItems(
      posting(null, 'x', 'degree'),
      says('met', [open.revisionId, done.revisionId]),
      [],
      [done, open],
      [],
      now,
    );
    expect(item!.status).toBe('met');
  });
});
