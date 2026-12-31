import { randomUUID } from 'node:crypto';
import type {
  ItemAssessment,
  PostingAnalysis,
  Requirement,
  RequirementPlace,
} from '@resumetailor/shared';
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
    new Map(),
  )[0]!;

describe('settleItems', () => {
  it('believes the model only with approved evidence', () => {
    // not a skill that a fact names, which would count without the model
    const term = 'Scheduling';
    expect(settle(says('met', [goWork.revisionId, randomUUID()]), { term })).toMatchObject({
      status: 'met',
      evidence: [goWork.revisionId],
      reason: 'Used Go',
    });
    expect(settle(says('partial', [goWork.revisionId]), { term }).status).toBe('partial');
    for (const said of [
      says('met', []),
      says('met', [randomUUID()]),
      says('not_met_confirmed', [goWork.revisionId]),
      [],
    ]) {
      expect(settle(said, { term })).toMatchObject({ status: 'unknown', evidence: [] });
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
          new Map(),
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
        posting(null, 'Scheduling', kind),
        says('met', [project.revisionId]),
        [],
        [...facts, project],
        [],
        now,
        new Map(),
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
      new Map(),
    );
    expect(item).toMatchObject({
      status: 'unknown',
      evidence: [goWork.revisionId, built.revisionId],
      reason:
        'Your dated facts that name it show 3 years in jobs, and 5 years with projects. The posting asks for 4 years.',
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
      'Your dated facts that name it show 3 years in jobs. The posting asks for 3 years and 6 months.',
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
          new Map(),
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
    const unapproved = { ...answer('met', randomUUID()), term: 'Scheduling' };
    expect(settle([], unapproved).status).toBe('unknown');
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
          new Map(),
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
          new Map(),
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

  // two dates, because one alone would be its graduation
  it.each(['2027', '2027-01'])('takes nothing from a degree that starts only %s', (start) => {
    const study = { kind: 'education', institution: null, credential: 'BSc', field: null };
    for (const item of both('degree', fact({ ...study, period: { start, end: 'present' } }))) {
      expect(item).toMatchObject({ status: 'unknown', evidence: [] });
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
      new Map(),
    );
    expect(item!.status).toBe('met');
  });
});

describe('a skill that the facts name', () => {
  const claim = (skill: string) => fact({ kind: 'skill_claim', skill, detail: null });
  const unsaid = (
    term: string,
    shown: ApprovedFact[],
    said: ItemAssessment[] = says('unknown', []),
    kind: Requirement['kind'] = 'skill',
  ) =>
    settleItems(
      posting(null, term, kind),
      said,
      [],
      shown,
      [{ canonical: 'Go', synonyms: ['Golang'] }],
      now,
      new Map(),
    )[0]!;

  it.each([
    ['C#', 'C#'],
    ['c#', ' C# '],
    ['Golang', 'Go'],
  ])('meets "%s" with a claim of "%s", whatever the model said', (term, skill) => {
    const named = claim(skill);
    for (const said of [says('unknown', []), says('met', []), []]) {
      expect(unsaid(term, [named], said)).toMatchObject({
        status: 'met',
        evidence: [named.revisionId],
        reason: 'Your facts name this skill.',
        by: 'code',
      });
    }
  });

  it('takes the skills of an accomplishment too, with the claims', () => {
    const named = claim('go');
    expect(unsaid('Golang', [goWork, named]).evidence).toEqual([
      goWork.revisionId,
      named.revisionId,
    ]);
    expect(unsaid('Golang', [goWork]).status).toBe('met');
  });

  it.each([
    ['C', 'C#'],
    ['C', 'C++'],
    ['C#', 'C'],
    ['Java', 'JavaScript'],
    ['JavaScript', 'Java'],
    ['Docker and monitoring tools', 'Docker'],
    ['Docker', 'Docker and monitoring tools'],
  ])('does not meet "%s" with a claim of "%s"', (term, skill) => {
    expect(unsaid(term, [claim(skill)])).toMatchObject({ status: 'unknown', evidence: [] });
  });

  it.each(['met', 'partial'])('meets a named skill that the model calls "%s" too', (status) => {
    const named = claim('Go');
    expect(unsaid('Go', [goWork, named], says(status, [goWork.revisionId]))).toMatchObject({
      status: 'met',
      evidence: [goWork.revisionId, named.revisionId],
      reason: 'Your facts name this skill.',
      by: 'code',
    });
  });

  it('keeps what the model showed of a skill that no fact names', () => {
    const shown = says('partial', [goWork.revisionId]);
    expect(unsaid('Rust', [goWork], shown)).toMatchObject({ status: 'partial', by: 'model' });
  });

  it('puts the answer of the user before the name of the skill', () => {
    const named = claim('Go');
    const answer = { itemId: ITEM, answer: 'partial' as const, factId: named.factId };
    const [item] = settleItems(
      posting(null, 'Go'),
      says('met', []),
      [answer],
      [named],
      [],
      now,
      new Map(),
    );
    expect(item).toMatchObject({ status: 'partial', by: 'user' });
  });

  it('counts for a skill only', () => {
    expect(unsaid('Go', [claim('Go')], says('unknown', []), 'other').status).toBe('unknown');
  });

  it('leaves what the user refused, and a word that the posting does not say', () => {
    const analysis = posting(null, 'Go');
    const settled = (answers: Parameters<typeof settleItems>[2]) =>
      settleItems(analysis, [], answers, [claim('Go')], [], now, new Map())[0]!.status;
    expect(settled([{ itemId: ITEM, answer: 'not_met', factId: null }])).toBe('not_met_confirmed');
    analysis.groups[0]!.items[0]!.sourceQuotes = [];
    expect(settled([])).toBe('unknown');
  });
});

describe('a degree with a single date', () => {
  // the date stands where an import puts it now, and where an older one put it
  const single = (date: string) =>
    (['start', 'end'] as const).map((side) =>
      fact({
        kind: 'education',
        institution: 'Example College',
        credential: 'BSc',
        field: null,
        period: { start: null, end: null, [side]: date },
      }),
    );
  const degree = (date: string) =>
    single(date).map((shown) => {
      const [item] = settleItems(
        posting(null, 'x', 'degree'),
        says('met', [shown.revisionId]),
        [],
        [shown],
        [],
        now,
        new Map(),
      );
      return item!.status;
    });

  // now is December 2026
  it.each(['2025-05', '2026', '2026-11', '2026-12'])('is earned by %s', (date) => {
    expect(degree(date)).toEqual(['met', 'met']);
  });

  it.each(['2027-01', '2027', '2028-05'])('is only expected for %s', (date) => {
    expect(degree(date)).toEqual(['partial', 'partial']);
  });
});

describe('years with a named tool', () => {
  const work = (
    skills: string[],
    text = 'Built it',
    container = 'job',
    period: object | null = null,
  ) => fact({ ...goWork.payload, text, skills, period }, container);
  const jobAt = (container: string, start: string, end: string) =>
    fact(
      {
        kind: 'employment',
        employer: 'Example Works',
        title: null,
        location: null,
        period: { start, end },
      },
      container,
    );
  const older = jobAt('older', '2020-01', '2022-12');
  const LIST = '1+ years of experience in C++, Python, and C#';
  const asked = (term: string, quote: string, part: Partial<Requirement> = {}): Requirement => ({
    id: randomUUID(),
    kind: 'years',
    term,
    importance: 'required',
    hard: false,
    minYears: 1,
    sourceQuotes: [quote],
    ...part,
  });
  const list = (...terms: string[]) => terms.map((term) => asked(term, LIST));
  const tools = ['Python', 'Java', 'JavaScript', 'C', 'C#', 'C++', 'Kotlin', 'R', 'UX'];
  const dictionary = [
    { canonical: 'Go', synonyms: ['Golang'] },
    ...tools.map((canonical) => ({ canonical, synonyms: [] })),
  ];
  // the first item, for which the model cites every fact and says that it is met
  const first = (
    items: Requirement[],
    shown: ApprovedFact[],
    answers: Parameters<typeof settleItems>[2] = [],
  ) =>
    settleItems(
      {
        title: null,
        company: null,
        dropped: [],
        groups: items.map((item) => ({ id: randomUUID(), mode: 'all_of' as const, items: [item] })),
      },
      [
        {
          itemId: items[0]!.id,
          status: 'met',
          evidence: shown.map(({ revisionId }) => revisionId),
          reason: 'Surely',
          by: 'model',
        },
      ],
      answers,
      shown,
      dictionary,
      now,
      new Map(),
    )[0]!;

  it('counts nothing for a known tool that no fact names, whatever the model said', () => {
    expect(first(list('C++', 'Python', 'C#'), [job, goWork])).toMatchObject({
      status: 'unknown',
      evidence: [],
      by: 'code',
      reason: 'Your dated facts that name it show 0 months in jobs. The posting asks for 1 year.',
    });
  });

  it('counts nothing for a claimed skill that no work names', () => {
    const claim = fact({ kind: 'skill_claim', skill: 'C++', detail: null });
    expect(first([asked('C++', '1+ years of C++')], [job, goWork, claim])).toMatchObject({
      status: 'unknown',
      evidence: [],
    });
  });

  it('counts the time of the job whose work names it, and of no other', () => {
    const python = work(['Python'], 'Built it', 'older');
    const shown = [job, goWork, older, python];
    const found = first([asked('Python', 'Python', { minYears: 4 })], shown);
    expect(found).toMatchObject({
      status: 'unknown',
      evidence: [python.revisionId],
      reason: 'Your dated facts that name it show 3 years in jobs. The posting asks for 4 years.',
    });
    expect(first([asked('Python', 'Python', { minYears: 3 })], shown).status).toBe('met');
  });

  it('takes the dates of the work itself before those of its job', () => {
    const python = work(['Python'], 'Built it', 'older', { start: '2022-01', end: '2022-06' });
    expect(first([asked('Python', 'Python')], [older, python]).reason).toContain('6 months');
  });

  it.each([
    ['Python', 'Wrote the Python services'],
    ['Golang', 'Wrote it in Golang.'],
    ['Python', 'Built Python-based services'],
    ['C++', 'Wrote the C++ services'],
    ['C#', 'Wrote it in C#.'],
    ['Python', 'Wrote (Python) and SQL tools'],
  ])('finds "%s" as a whole word of "%s"', (term, text) => {
    const named = work([], text);
    expect(first([asked(term, term)], [job, named])).toMatchObject({
      status: 'met',
      evidence: [named.revisionId],
    });
  });

  it.each([
    ['Python', 'Wrote Pythonic code'],
    ['C#', 'Wrote the C services'],
    ['Java', 'Wrote the JavaScript client'],
    // the ordinary word, and not the language
    ['Go', 'Got the team ready to go'],
    // a part of a joined word is not the name
    // one or two letters are too little to tell from another word, an initial or a grade
    ['Go', 'Owned the Go To Market plan'],
    ['Golang', 'Wrote it in Go.'],
    ['UX', 'Sold to the R&UX group'],
    ['C', 'Ported it to C.'],
    ['R', 'Led R&D for Robin R. Sample'],
  ])('does not find "%s" in "%s"', (term, text) => {
    expect(first([asked(term, term)], [job, work([], text)])).toMatchObject({
      status: 'unknown',
      evidence: [],
    });
  });

  it('takes a skill of one letter from the list of the work only', () => {
    const named = work(['C']);
    expect(first([asked('C', 'C')], [job, named])).toMatchObject({
      status: 'met',
      evidence: [named.revisionId],
    });
  });

  it.each([
    ['software development', '1+ years of software development experience with Java'],
    ['development', '1+ years of development and testing'],
    ['software development experience', LIST],
  ])('counts cited work for "%s", which is no known skill, in "%s"', (term, quote) => {
    const items = [asked(term, quote), asked('testing', quote)];
    expect(first(items, [job, goWork])).toMatchObject({
      status: 'met',
      evidence: [job.revisionId, goWork.revisionId],
    });
  });

  // accepted: code can't tell a tool that nobody knows from any other words
  it('counts cited work for a tool that nobody knows', () => {
    const items = [asked('Temporal', '1+ years of Temporal or Java')];
    expect(first(items, [job, goWork])).toMatchObject({
      status: 'met',
      evidence: [job.revisionId, goWork.revisionId],
    });
  });

  // a skill that the user claims is no tool for that: its years are those of the work, as before
  it.each(['Software development', 'Project management'])(
    'counts cited work as before for "%s", though it is claimed as a skill',
    (term) => {
      const claim = fact({ kind: 'skill_claim', skill: term, detail: null });
      expect(first([asked(term, `1+ years of ${term}`)], [job, goWork, claim]).status).toBe('met');
    },
  );

  it('counts nothing for a claimed tool of one word that no work names', () => {
    const claim = fact({ kind: 'skill_claim', skill: 'Temporal', detail: null });
    const items = [asked('Temporal', '1+ years of Temporal')];
    expect(first(items, [job, goWork, claim])).toMatchObject({ status: 'unknown', evidence: [] });
  });

  it('counts the fact that the user answered with, which may not name it', () => {
    const items = list('C++', 'Python');
    const answer = { itemId: items[0]!.id, answer: 'met' as const, factId: job.factId };
    expect(first(items, [job, goWork], [answer])).toMatchObject({
      status: 'met',
      evidence: [job.revisionId],
    });
  });
});

describe('settleItems and the answers for application forms', () => {
  const onForm = (
    analysis: PostingAnalysis,
    place: RequirementPlace = 'form',
  ): PostingAnalysis => ({
    ...analysis,
    groups: analysis.groups.map((group) => ({ ...group, sorted: { place, by: 'code' as const } })),
  });
  const permit = posting(null, 'Valid driver’s license', 'eligibility');
  const saved = (answer: boolean) => new Map([[ITEM, answer]]);
  const none = new Map<string, boolean>();
  const settled = (
    analysis: PostingAnalysis,
    formAnswers: ReadonlyMap<string, boolean>,
    {
      said = [] as ItemAssessment[],
      answers = [] as Parameters<typeof settleItems>[2],
      shown = facts,
    } = {},
  ) => settleItems(analysis, said, answers, shown, [], now, formAnswers)[0]!;

  it.each([
    [true, 'met', 'You answered this for the application form: yes.'],
    [false, 'not_met_confirmed', 'You answered this for the application form: no.'],
  ])('takes a form answer of %s as the user’s word, with no evidence', (answer, status, reason) => {
    expect(settled(onForm(permit), saved(answer))).toEqual({
      itemId: ITEM,
      status,
      evidence: [],
      reason,
      by: 'user',
    });
  });

  it('takes the answer to one requirement for no other', () => {
    expect(settled(onForm(permit), new Map([[randomUUID(), true]])).status).toBe('unknown');
  });

  it.each(['resume', 'assumed'] as const)('counts no form answer on the %s', (place) => {
    expect(settled(onForm(permit, place), saved(true)).status).toBe('unknown');
    // a group that is not sorted counts as one of the resume
    expect(settled(permit, saved(true)).status).toBe('unknown');
  });

  it('counts an approved fact as before where nothing was answered', () => {
    const license = fact({ kind: 'eligibility', topic: 'other', statement: 'Licensed driver' });
    const options = { said: says('met', [license.revisionId]), shown: [...facts, license] };
    expect(settled(onForm(permit), none, options)).toMatchObject({
      status: 'met',
      evidence: [license.revisionId],
      by: 'model',
    });
    expect(settled(onForm(permit), saved(false), options).status).toBe('not_met_confirmed');
  });

  it('puts the form answer before an earlier gap answer, which counts without it', () => {
    const answers = [{ itemId: ITEM, answer: 'not_met' as const, factId: null }];
    expect(settled(onForm(permit), saved(true), { answers }).status).toBe('met');
    expect(settled(onForm(permit), none, { answers }).status).toBe('not_met_confirmed');
  });

  it('leaves a requirement without a quote unknown', () => {
    const [group] = onForm(permit).groups;
    const unquoted = {
      ...permit,
      groups: [{ ...group!, items: [{ ...group!.items[0]!, sourceQuotes: [] }] }],
    };
    expect(settled(unquoted, saved(true)).status).toBe('unknown');
  });
});
