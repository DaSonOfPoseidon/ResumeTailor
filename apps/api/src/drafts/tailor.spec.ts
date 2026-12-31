import { randomUUID } from 'node:crypto';
import type { FactPayload, Metric, PostingAnalysis, Requirement } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { newDocument } from './entries.js';
import {
  linesFrom,
  skillItems,
  type TailorEntry,
  tailoredText,
  tailorEntries,
  tailorInput,
} from './tailor.js';

const NOW = new Date('2026-12-15T00:00:00Z');

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;
const fact = (payload: FactPayload, containerId: string | null = null): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId,
  payload,
});
const job = (
  containerId: string,
  title: string,
  start: string | null,
  end: string | null,
  employer = 'Example Works',
) =>
  fact(
    {
      kind: 'employment',
      schemaVersion: 1,
      employer,
      title,
      location: null,
      period: { start, end },
    },
    containerId,
  );
const project = (containerId: string, name: string) =>
  fact(
    {
      kind: 'project',
      schemaVersion: 1,
      name,
      url: 'https://example.org/alex',
      period: { start: '2025', end: 'present' },
    },
    containerId,
  );
const did = (containerId: string | null, text: string, part: Partial<Accomplishment> = {}) =>
  fact(
    {
      kind: 'accomplishment',
      schemaVersion: 1,
      text,
      use: 'free',
      action: 'wrote',
      object: 'a tool',
      method: null,
      context: null,
      skills: [],
      period: null,
      metrics: [],
      ...part,
    },
    containerId,
  );
const claim = (skill: string) =>
  fact({ kind: 'skill_claim', schemaVersion: 1, skill, detail: null });
const faster: Metric = {
  id: randomUUID(),
  type: 'change',
  direction: 'decrease',
  subject: 'page load time',
  by: 40,
  unit: '%',
  period: null,
};

const requirement = (term: string, part: Partial<Requirement> = {}): Requirement => ({
  id: randomUUID(),
  kind: 'skill',
  term,
  importance: 'required',
  hard: false,
  minYears: null,
  sourceQuotes: [term],
  ...part,
});
const analysis = (...terms: string[]): PostingAnalysis => ({
  title: 'Backend Developer',
  company: 'Sample Trust',
  groups: terms.map((term) => ({ id: randomUUID(), mode: 'all_of', items: [requirement(term)] })),
  dropped: [],
});

const texts = (units: { text: string }[]) => units.map((unit) => unit.text);
const many = (containerId: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    did(containerId, `Wrote tool of kind ${'x'.repeat(i + 1)}`),
  );

describe('which accomplishments stand under which entry, and how many lines', () => {
  it('gives the newest job 5 lines, another job 3 and a project 2, never more than its facts', () => {
    const [now, old, older, side] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const heads = [
      job(old, 'Engineer', '2016', '2019', 'Northwind Labs'),
      job(now, 'Senior Engineer', '2020', 'present'),
      job(older, 'Intern', '2015', '2015', 'Sample Trust'),
      project(side, 'Route Planner'),
    ];
    const facts = [...heads, ...many(now, 6), ...many(old, 4), ...many(older, 1), ...many(side, 3)];

    const entries = tailorEntries(facts, [], NOW);

    expect(entries.map((e) => [e.entryId, e.max, e.facts.length])).toEqual([
      [heads[1]!.factId, 5, 6],
      [heads[0]!.factId, 3, 4],
      [heads[2]!.factId, 1, 1],
      [heads[3]!.factId, 2, 3],
    ]);
  });

  it('puts each line of two titles at one employer under one of them, by its dates', () => {
    const works = randomUUID();
    const junior = job(works, 'Junior Engineer', '2016', '2018');
    const senior = job(works, 'Senior Engineer', '2019', 'present');
    const undated = did(works, 'Wrote one');
    const early = did(works, 'Wrote two', { period: { start: '2017', end: '2017' } });
    const still = did(works, 'Wrote three', { period: { start: '2017', end: 'present' } });
    const across = did(works, 'Wrote four', { period: { start: '2018', end: '2020' } });

    const entries = tailorEntries([junior, senior, undated, early, still, across], [], NOW);

    expect(entries.map((e) => [e.entryId, e.facts])).toEqual([
      [senior.factId, [undated, still, across]],
      [junior.factId, [early]],
    ]);
  });

  it('leaves out what has not started, what stands under no job or project, and a removed entry', () => {
    const [works, school] = [randomUUID(), randomUUID()];
    const junior = job(works, 'Junior Engineer', '2016', '2018');
    const senior = job(works, 'Senior Engineer', '2019', 'present');
    const kept = did(works, 'Wrote one');
    const facts = [
      junior,
      senior,
      kept,
      did(works, 'Wrote early', { period: { start: '2017', end: '2017' } }),
      did(works, 'Wrote later', { period: { start: '2099', end: null } }),
      did(null, 'Wrote alone'),
      did(school, 'Wrote at school'),
    ];

    // the older title is left out of the draft: its work does not move to the newer one
    const entries = tailorEntries(facts, [junior.factId], NOW);

    expect(entries.map((e) => [e.entryId, e.facts])).toEqual([[senior.factId, [kept]]]);
  });
});

describe('what the model is given', () => {
  it('has the parts, a label for each result that starts with a verb, and a line without results', () => {
    const works = randomUUID();
    const change = did(works, 'Rewrote queries, cutting page load time 40%', {
      action: 'rewrote',
      object: 'the queries',
      method: 'by adding indexes',
      skills: ['SQL'],
      metrics: [faster, { ...faster, id: randomUUID(), subject: 'memory use', period: 'in 2025' }],
    });
    const counted = did(works, 'Served 40 teams from 90 ms to 20 ms', {
      metrics: [
        {
          id: randomUUID(),
          type: 'count',
          lead: 'served',
          value: 40,
          atLeast: false,
          unit: null,
          what: 'teams',
          period: null,
        },
        {
          id: randomUUID(),
          type: 'from_to',
          subject: 'latency',
          from: 90,
          to: 20,
          unit: 'ms',
          period: null,
        },
      ],
    });
    const quoted = did(works, 'Received the Spot Award', { use: 'quote_only' });
    const plain = did(works, 'Wrote a sample tool');
    const posting = analysis('SQL', 'Kubernetes');
    const entry = { entryId: randomUUID(), containerId: works, max: 3 };

    const { input, source } = tailorInput(posting, {
      ...entry,
      facts: [change, counted, quoted, plain],
    });

    expect(input).toEqual({
      maxLines: 3,
      posting: {
        title: 'Backend Developer',
        requirements: [
          { ref: 'R1', kind: 'skill', term: 'SQL', hard: false },
          { ref: 'R2', kind: 'skill', term: 'Kubernetes', hard: false },
        ],
      },
      facts: [
        {
          ref: 'F1',
          action: 'rewrote',
          object: 'the queries',
          method: 'by adding indexes',
          skills: ['SQL'],
          results: [
            ['{M1a} reduced page load time by 40%', '{M1b} reducing page load time by 40%'],
            ['{M2a} reduced memory use by 40% in 2025', '{M2b} reducing memory use by 40% in 2025'],
          ],
        },
        {
          ref: 'F2',
          action: 'wrote',
          object: 'a tool',
          results: [
            ['{M3a} served 40 teams'],
            [
              '{M4a} reduced latency from 90 ms to 20 ms',
              '{M4b} reducing latency from 90 ms to 20 ms',
            ],
          ],
        },
        { ref: 'F3', quote: 'Received the Spot Award' },
        { ref: 'F4', action: 'wrote', object: 'a tool', line: 'Wrote a sample tool' },
      ],
    });
    expect(source.facts).toEqual([
      change.revisionId,
      counted.revisionId,
      quoted.revisionId,
      plain.revisionId,
    ]);
    expect(source.labels.M4b).toEqual({
      fact: 1,
      words: 'reducing latency from 90 ms to 20 ms',
      about: 'latency',
    });
    expect(source.labels.M3a).toEqual({ fact: 1, words: 'served 40 teams', about: 'teams' });
    // the form without a verb is not offered
    expect(source.labels).not.toHaveProperty('M4c');
  });

  it('has only the requirements that are on the resume', () => {
    const posting = analysis('SQL', 'US citizenship', 'Attention to detail', 'Go');
    const places = ['resume', 'form', 'assumed'] as const;
    places.forEach((place, at) => {
      posting.groups[at]!.sorted = { place, by: 'model' };
    });

    const { input } = tailorInput(posting, {
      entryId: randomUUID(),
      containerId: randomUUID(),
      max: 1,
      facts: [did(null, 'Wrote a sample tool')],
    });

    // the last one is not sorted, which counts as the resume
    expect(input.posting.requirements).toEqual([
      { ref: 'R1', kind: 'skill', term: 'SQL', hard: false },
      { ref: 'R2', kind: 'skill', term: 'Go', hard: false },
    ]);
  });
});

describe('the lines made of a reply', () => {
  const works = randomUUID();
  const head = job(works, 'Engineer', '2020', 'present');
  const queries = did(works, 'Rewrote the billing queries, cutting page load time 40%.', {
    skills: ['SQL'],
    metrics: [faster],
  });
  const tool = did(works, 'Wrote a sample tool');
  const award = did(works, 'Received the  Spot Award.', { use: 'quote_only' });
  const meetups = did(works, 'Hosted meetups', {
    metrics: [{ ...faster, id: randomUUID(), subject: 'setup time' }],
  });
  const facts = [head, queries, tool, award, meetups];
  const entry: TailorEntry = {
    entryId: head.factId,
    containerId: works,
    max: 5,
    facts: [queries, tool, award, meetups],
  };
  const { source } = tailorInput(analysis('SQL'), entry);
  const dictionary = [{ canonical: 'Kubernetes', synonyms: [] }];
  const lines = (
    reply: { facts: string[]; text: string }[],
    { max = entry.max, now = facts, own = entry.facts } = {},
  ) =>
    linesFrom(
      reply,
      source,
      { ...entry, max, facts: own },
      { facts: now, skills: dictionary, now: NOW },
    );

  it('puts the wordings in and starts with a capital letter', () => {
    expect(
      lines([
        { facts: ['F1'], text: '{M1a}  by rewriting the billing queries in SQL.' },
        { facts: ['F2'], text: 'wrote a sample tool for the U.S.' },
      ]),
    ).toEqual([
      {
        kind: 'bullet',
        text: 'Reduced page load time by 40% by rewriting the billing queries in SQL.',
        supportingFactRevisionIds: [queries.revisionId],
        origin: 'worded',
      },
      {
        kind: 'bullet',
        text: 'Wrote a sample tool for the U.S.',
        supportingFactRevisionIds: [tool.revisionId],
        origin: 'worded',
      },
    ]);
  });

  it.each([
    ['adds a full stop, as the first cited fact has one', ['F1'], 'Rewrote queries', '.'],
    ['writes no second full stop', ['F1'], 'Rewrote queries.', '.'],
    ['puts the full stop in place of a comma', ['F1'], 'Rewrote queries,', '.'],
    ['takes the full stop off, as the first cited fact has none', ['F2'], 'Wrote a tool.', ''],
    ['goes by the first cited fact: without', ['F2', 'F1'], 'Wrote a tool.', ''],
    ['goes by the first cited fact: with', ['F1', 'F2'], 'Wrote a tool', '.'],
  ])('%s', (_, refs, text, stop) => {
    expect(texts(lines([{ facts: refs, text }]))).toEqual([`${text.replace(/[.,]$/, '')}${stop}`]);
  });

  it('writes the original line for a text of a comma alone, not a full stop', () => {
    expect(texts(lines([{ facts: ['F1'], text: ',' }]))).toEqual([
      'Rewrote the billing queries, cutting page load time 40%.',
    ]);
  });

  it('adds no full stop after one of an abbreviation or after a question mark', () => {
    const ended = [
      'Wrote tools for the U.S.',
      'Asked why pages were slow?',
      'Wrote tools and more…',
    ];
    for (const text of ended) {
      expect(texts(lines([{ facts: ['F1'], text }]))).toEqual([text]);
    }
  });

  it('takes the dot of an abbreviation at the end of a fact for no full stop', () => {
    const own = [
      { ...queries, payload: { ...queries.payload, text: 'Rewrote queries for the U.S.' } },
    ] as TailorEntry['facts'];

    expect(
      texts(lines([{ facts: ['F1'], text: 'Rewrote queries' }], { own, now: [head, ...own] })),
    ).toEqual(['Rewrote queries']);
  });

  it('copies a quote-only line byte for byte, whatever the model wrote for it', () => {
    for (const text of ['', 'Won an award']) {
      expect(lines([{ facts: ['F3'], text }])).toEqual([
        {
          kind: 'bullet',
          text: 'Received the  Spot Award.',
          supportingFactRevisionIds: [award.revisionId],
          origin: 'quoted',
        },
      ]);
    }
  });

  it.each([
    ['a number of its own', ['F1'], 'Cut costs by 90%'],
    ['a label that is none', ['F1'], 'Rewrote queries, {M9a}'],
    ['the label of a fact that the line does not cite', ['F1'], 'Rewrote queries, {M2a}'],
    ['a label that is cut off', ['F1'], 'Rewrote queries, {M1a'],
    ['braces around no label', ['F1'], 'Rewrote {the} queries'],
    ['a label twice', ['F1'], '{M1a} and {M1a}'],
    ['one result in two forms', ['F1'], '{M1a}, {M1b}'],
    ['a fact that is none', ['F1', 'F9'], 'Rewrote queries'],
    ['a skill that no cited fact has', ['F1'], 'Rewrote queries with Kubernetes'],
    ['the employer of another job', ['F1'], 'Rewrote queries at Northwind Labs'],
    ['no text', ['F1'], ' '],
    ['more text than a unit holds', ['F1'], 'Rewrote '.repeat(200)],
    ['a quote-only fact merged into it', ['F1', 'F3'], 'Rewrote queries and received an award'],
    ['a past verb right after "by"', ['F1'], 'Rewrote the billing queries by {M1a}'],
    ['a past verb right after "From"', ['F1'], 'From {M1a} to faster queries'],
    ['a past verb right after "to"', ['F1'], 'Rewrote queries to  {M1a}'],
    ['the words of a result written twice', ['F1'], '{M1a}, Reduced page load time by 40%'],
  ])('falls back to the original line after %s', (_, cited, text) => {
    const other = job(randomUUID(), 'Intern', '2015', '2015', 'Northwind Labs');

    expect(lines([{ facts: cited, text }], { now: [...facts, other] })).toEqual([
      {
        kind: 'bullet',
        text: 'Rewrote the billing queries, cutting page load time 40%.',
        supportingFactRevisionIds: [queries.revisionId],
        origin: 'fallback',
      },
    ]);
  });

  it.each([
    ['by', 'Rewrote queries, by {M1b}'],
    ['from', 'Moved from {M1b} with guesses to measured work'],
    ['to', 'Rewrote queries, leading to {M1b}'],
  ])('keeps an "-ing" verb right after "%s"', (word, text) => {
    expect(lines([{ facts: ['F1'], text }])).toEqual([
      expect.objectContaining({
        text: `${text.replace('{M1b}', 'reducing page load time by 40%')}.`,
        origin: 'worded',
      }),
    ]);
  });

  it('keeps a line with a word that only ends like "by", and one that repeats 3 words', () => {
    expect(texts(lines([{ facts: ['F1'], text: 'Rewrote queries, thereby {M1b}' }]))).toEqual([
      'Rewrote queries, thereby reducing page load time by 40%.',
    ]);
    // a part of what the result is about, "page load time", is no restatement of it
    expect(texts(lines([{ facts: ['F1'], text: 'Rewrote the page cache, {M1b}' }]))).toEqual([
      'Rewrote the page cache, reducing page load time by 40%.',
    ]);
    const twice = 'Wrote a sample tool to test a sample tool';
    expect(texts(lines([{ facts: ['F2'], text: twice }]))).toEqual([twice]);
  });

  // what a local model has written: the line's own words, and then the label that stands for them
  it.each([
    [
      'Helped migrate 14 services from virtual machines to Docker',
      {
        type: 'count',
        lead: 'helped migrate',
        value: 14,
        atLeast: false,
        unit: null,
        what: 'services from virtual machines to Docker',
      },
      'Helped migrate 14 services from virtual machines to Docker, {M1a}',
    ],
    [
      'Added indexes that took report load time from 12 s to 3 s',
      { type: 'from_to', subject: 'report load time', from: 12, to: 3, unit: 's' },
      'Added indexes that took report load time from 12 s to 3 s, {M1a}',
    ],
    [
      'Served 40 teams',
      { type: 'count', lead: 'served', value: 40, atLeast: false, unit: null, what: 'teams' },
      'Served 40 teams, {M1a}',
    ],
    [
      'Reduced costs by 40%',
      { type: 'change', direction: 'decrease', subject: 'costs', by: 40, unit: '%' },
      'Reduced costs by 40%, {M1b}',
    ],
    [
      'Reduced page load time by 40%',
      { type: 'change', direction: 'decrease', subject: 'page load time', by: 40, unit: '%' },
      'Reduced page load time, {M1b}',
    ],
    [
      'Cut costs by 40%',
      { type: 'change', direction: 'decrease', subject: 'Costs', by: 40, unit: '%' },
      'Reduced costs: {M1b}',
    ],
  ] as const)('does not write "%s" twice in one line', (line, result, text) => {
    const stated = did(works, line, {
      metrics: [{ ...result, id: randomUUID(), period: null }],
    });
    const only: TailorEntry = { ...entry, facts: [stated] };
    const { source } = tailorInput(analysis('SQL'), only);

    expect(
      linesFrom([{ facts: ['F1'], text }], source, only, {
        facts: [head, stated],
        skills: [],
        now: NOW,
      }),
    ).toEqual([
      {
        kind: 'bullet',
        text: line,
        supportingFactRevisionIds: [stated.revisionId],
        origin: 'fallback',
      },
    ]);
  });

  it('keeps a line whose name with a digit is in the words of its label too', () => {
    const moved = did(works, 'Moved EC2 hosts, cutting EC2 costs 40%', {
      skills: ['EC2'],
      metrics: [{ ...faster, id: randomUUID(), subject: 'EC2 costs' }],
    });
    const only: TailorEntry = { ...entry, facts: [moved] };
    const { source } = tailorInput(analysis('SQL'), only);
    const reply = [{ facts: ['F1'], text: 'Moved EC2 hosts, {M1b}' }];

    expect(
      texts(linesFrom(reply, source, only, { facts: [head, moved], skills: [], now: NOW })),
    ).toEqual(['Moved EC2 hosts, reducing EC2 costs by 40%']);
  });

  it('keeps a line that only says more strongly what the fact does', () => {
    expect(texts(lines([{ facts: ['F2'], text: 'Led the sample tool' }]))).toEqual([
      'Led the sample tool',
    ]);
  });

  it('keeps the first of two lines of one fact, and writes no original line twice', () => {
    expect(
      texts(
        lines([
          { facts: ['F2'], text: 'Wrote a tool' },
          { facts: ['F2'], text: 'Wrote a sample' },
          { facts: ['F1', 'F2'], text: 'Wrote queries and a tool' },
          { facts: ['F1'], text: 'Cut costs by 90%' },
          { facts: ['F1', 'F4'], text: 'Cut 90 costs' },
          { facts: ['F4'], text: 'Hosted meetups' },
        ]),
      ),
    ).toEqual([
      'Wrote a tool',
      'Rewrote the billing queries, cutting page load time 40%.',
      'Hosted meetups',
    ]);
  });

  it('keeps the model’s order up to the most lines', () => {
    const reply = [
      { facts: ['F4'], text: 'Hosted meetups' },
      { facts: ['F9'], text: 'Wrote nothing' },
      { facts: ['F2'], text: 'Wrote a tool' },
      { facts: ['F1'], text: 'Rewrote queries' },
    ];

    expect(texts(lines(reply, { max: 2 }))).toEqual(['Hosted meetups', 'Wrote a tool']);
  });

  it('writes the original lines when nothing of the reply can be used', () => {
    for (const reply of [[], [{ facts: ['F9'], text: 'Wrote' }], [{ facts: [], text: 'Wrote' }]]) {
      expect(lines(reply, { max: 3 }).map((u) => [u.text, u.origin])).toEqual([
        ['Rewrote the billing queries, cutting page load time 40%.', 'fallback'],
        ['Wrote a sample tool', 'fallback'],
        ['Received the  Spot Award.', 'quoted'],
      ]);
    }
  });

  it('uses no fact that changed or went since the prompt was built', () => {
    const revised = { ...queries, revisionId: randomUUID() } as TailorEntry['facts'][number];
    const own = [revised, tool, award] as TailorEntry['facts'];
    const now = [head, ...own];

    expect(
      lines(
        [
          { facts: ['F1'], text: 'Rewrote queries' },
          { facts: ['F1', 'F2'], text: 'Wrote queries and a tool' },
          { facts: ['F4'], text: 'Hosted meetups' },
        ],
        { now, own },
      ).map((u) => [u.text, u.supportingFactRevisionIds]),
    ).toEqual([['Wrote a sample tool', [tool.revisionId]]]);
  });
});

describe('the skills', () => {
  it('lists the approved claims, those that the posting asks for first, at most 20', () => {
    const facts = [
      claim('Excel'),
      claim('Golang'),
      claim('Go'),
      claim('SQL'),
      ...Array.from({ length: 30 }, (_, i) => claim(`Tool ${'x'.repeat(i + 1)}`)),
    ];
    const skills = [{ canonical: 'Go', synonyms: ['Golang'] }];

    const items = skillItems(analysis('SQL', 'go'), facts, skills, NOW);

    expect(items).toHaveLength(20);
    expect(texts(items).slice(0, 4)).toEqual(['SQL', 'Golang', 'Excel', 'Tool x']);
    expect(items[0]).toEqual({
      kind: 'skill_item',
      text: 'SQL',
      supportingFactRevisionIds: [facts[3]!.revisionId],
      origin: 'quoted',
    });
  });

  it('puts no claim first for what a form asks or everyone claims', () => {
    const posting = analysis('Lifting', 'Teamwork', 'SQL');
    posting.groups[0]!.sorted = { place: 'form', by: 'model' };
    posting.groups[1]!.sorted = { place: 'assumed', by: 'model' };
    const facts = [claim('Excel'), claim('Lifting'), claim('Teamwork'), claim('SQL')];

    expect(texts(skillItems(posting, facts, [], NOW))).toEqual([
      'SQL',
      'Excel',
      'Lifting',
      'Teamwork',
    ]);
  });
});

describe('the text of a whole draft', () => {
  it('writes the work that went to a newer title since the prompt there, and only there', () => {
    const works = randomUUID();
    const junior = job(works, 'Junior Engineer', '2016', 'present');
    const wrote = did(works, 'Wrote one');
    // dated before the newer title, so it stays with the older one
    const early = did(works, 'Wrote two', { period: { start: '2017', end: '2017' } });
    const entry = tailorEntries([junior, wrote, early], [], NOW)[0]!;
    const { source } = tailorInput(analysis('Go'), entry);
    const replies = new Map([
      [junior.factId, { source, lines: [{ facts: ['F1'], text: 'Wrote a first tool' }] }],
    ]);
    // approved after the model was asked about the older title
    const senior = job(works, 'Senior Engineer', '2024', 'present');
    const facts = [junior, senior, wrote, early];
    const contact = { name: 'Alex Example', emails: [], phones: [], addressLines: [], urls: [] };
    const document = newDocument(contact, facts);

    const written = tailoredText(document, {
      analysis: analysis('Go'),
      facts,
      skills: [],
      replies,
      now: NOW,
    });

    expect([...written].slice(0, 2).map(([id, units]) => [id, texts(units)])).toEqual([
      [senior.factId, ['Wrote one']],
      [junior.factId, ['Wrote two']],
    ]);
  });

  it('has lines for jobs and projects and the skills, and leaves education alone', () => {
    const [works, side, school] = [randomUUID(), randomUUID(), randomUUID()];
    const heads = [
      job(works, 'Engineer', '2020', 'present'),
      project(side, 'Route Planner'),
      fact(
        {
          kind: 'education',
          schemaVersion: 1,
          institution: 'Sample State University',
          credential: 'BSc',
          field: null,
          period: { start: '2008', end: '2012' },
        },
        school,
      ),
    ];
    const facts = [...heads, did(works, 'Wrote one'), did(side, 'Wrote two'), claim('Go')];
    const contact = { name: 'Alex Example', emails: [], phones: [], addressLines: [], urls: [] };
    const document = newDocument(contact, facts);
    const entry = tailorEntries(facts, [], NOW)[0]!;
    const { source } = tailorInput(analysis('Go'), entry);
    const replies = new Map([
      [heads[0]!.factId, { source, lines: [{ facts: ['F1'], text: 'Wrote a tool' }] }],
    ]);

    const written = tailoredText(document, {
      analysis: analysis('Go'),
      facts,
      skills: [],
      replies,
      now: NOW,
    });

    const skillsEntry = document.sections[3]!.entries[0]!.id;
    expect([...written].map(([id, units]) => [id, texts(units)])).toEqual([
      [heads[0]!.factId, ['Wrote a tool']],
      // no reply for it: the user's own lines
      [heads[1]!.factId, ['Wrote two']],
      [skillsEntry, ['Go']],
    ]);
  });
});
