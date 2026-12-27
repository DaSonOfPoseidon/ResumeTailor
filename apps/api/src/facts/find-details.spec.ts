import { type FactPayload, type FactSuggestion, wordingsOf } from '@resumetailor/shared';
import type { FoundDetails } from '../llm/tasks/find-details.js';
import { detailsOf } from './find-details.js';

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;
type Result = FoundDetails['results'][number];

const line = (text: string, fields: Partial<Accomplishment> = {}): Accomplishment => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text,
  use: 'free',
  action: null,
  object: null,
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
  ...fields,
});
const stated = (fields: Partial<Result> & Pick<Result, 'type'>): Result => ({
  direction: '',
  subject: '',
  from: '',
  to: '',
  amount: '',
  what: '',
  period: '',
  ...fields,
});
const change = (subject: string, amount: string, fields: Partial<Result> = {}) =>
  stated({ type: 'change', direction: 'decrease', subject, amount, ...fields });
const range = (subject: string, from: string, to: string) =>
  stated({ type: 'from_to', subject, from, to });
const count = (amount: string, what: string) => stated({ type: 'count', amount, what });

const dictionary = [
  { canonical: 'Python', synonyms: [] },
  { canonical: 'Kubernetes', synonyms: ['k8s'] },
  { canonical: 'C++', synonyms: [] },
];

const read = (text: string, ...found: Result[]) =>
  detailsOf({ results: found, skills: [] }, line(text), { dictionary: [], record: [] });
// each ticked result as its first wording
const ticked = ({ results }: FactSuggestion) => results.map((metric) => wordingsOf(metric)[0]);
const drafts = (text: string, ...found: Result[]) => read(text, ...found).drafts;
const skills = (
  text: string,
  found: string[],
  known: { fact?: string[]; record?: string[] } = {},
) =>
  detailsOf({ results: [], skills: found }, line(text, { skills: known.fact ?? [] }), {
    dictionary,
    record: known.record ?? [],
  }).skills;

describe('results that code can place', () => {
  it.each([
    [
      'Reduced report preparation from 45 minutes to 8 minutes with a script',
      range('report preparation', '45 minutes', '8 minutes'),
      'reduced report preparation from 45 minutes to 8 minutes',
    ],
    [
      'Managed a fleet of 120+ network switches across 14 sites',
      count('120+', 'network switches'),
      'Managed a fleet of 120+ network switches',
    ],
    ['Saved $12,000 a year by using a script', count('$12,000', 'a year'), 'Saved $12,000 a year'],
  ])('are results: %s', (text, result, wording) => {
    const found = read(text, result);

    expect(ticked(found)).toEqual([wording]);
    expect(found.drafts).toEqual([]);
  });

  it('lists a result once, and no draft with its amounts', () => {
    const text = 'Reduced page load time by 30%';
    // not placed: a word that the line doesn't have in this field
    const unplaced = change('page load time', '30%', { what: 'more' });
    const placed = change('page load time', '30%');
    expect(drafts(text, unplaced)).toHaveLength(1);

    const found = read(text, unplaced, placed, placed);

    expect(ticked(found)).toEqual(['reduced page load time by 30%']);
    expect(found.drafts).toEqual([]);
  });
});

describe('drafts of results that only stand in the line', () => {
  it('has no direction for a change, whatever the reply and the line say', () => {
    const found = read('Helped a team cut costs by 30%', change('costs', '30%'));

    expect(found.results).toEqual([]);
    expect(found.drafts).toEqual([
      { type: 'change', direction: null, subject: 'costs', by: 30, unit: '%' },
    ]);
  });

  it('holds both values of a range', () => {
    expect(
      drafts('Brought build time from 40 min to 5 min', range('build time', '40 min', '5 min')),
    ).toEqual([{ type: 'from_to', subject: 'build time', from: 40, to: 5, unit: 'min' }]);
  });

  it('holds a count with the words before it', () => {
    expect(
      drafts('Then raised $12,000+ in grants last year', count('$12,000+', 'in grants')),
    ).toEqual([
      {
        type: 'count',
        lead: 'Then raised',
        value: 12000,
        atLeast: true,
        unit: '$',
        what: 'in grants',
      },
    ]);
  });

  it('copies every piece from the line, whatever the case of the reply', () => {
    expect(
      drafts('Then cut Page load time by 30 Minutes', change('page LOAD time', '30 minutes')),
    ).toEqual([
      { type: 'change', direction: null, subject: 'Page load time', by: 30, unit: 'Minutes' },
    ]);
  });

  it.each([
    ['that isn’t there', 'page load time'],
    ['that is a part of a word', 'cost'],
    ['that the reply left empty', ''],
  ])('leaves a subject %s for the user', (_, subject) => {
    expect(drafts('Then cut costs by 30%', change(subject, '30%'))).toMatchObject([
      { subject: '' },
    ]);
  });

  it('leaves what was counted for the user when it isn’t there', () => {
    expect(drafts('Ran 40 users', count('40', 'user'))).toMatchObject([{ what: '' }]);
  });

  it('leaves words that are too long for their field for the user', () => {
    const long = 'x'.repeat(201);
    const text = `Then cut ${long} by 30% for 40 ${long}`;

    expect(drafts(text, change(long, '30%'), count('40', long))).toMatchObject([
      { subject: '' },
      { what: '' },
    ]);
  });

  it.each([
    ['users)', 'Then hosted meetups (for 40 users) daily'],
    ['“users”', 'Then ran meetups for 40 “users”'],
  ])('leaves counted words with a mark of a pair for the user: %s', (what, text) => {
    expect(drafts(text, count('40', what))).toMatchObject([{ what: '' }]);
  });

  it.each([
    ['Then kept 30 racks busy', 'Then kept'],
    ['Kept 30 racks busy', 'Kept'],
    ['30 racks kept running', ''],
    ['Set up labs, with 30 racks busy', 'with'],
    ['Set up labs; 30 racks busy', ''],
    ['Set up labs: 30 racks busy', ''],
    // a mark on a word ends the lead-in, so that it holds no half of a pair and no end of a sentence
    ['Hosted meetups (for 30 racks busy)', ''],
    ['Hosted meetups (30 racks busy)', ''],
    ['Kept racks (the new ones) 30 racks busy', ''],
    ['Ran the “Alpha” 30 racks busy', ''],
    ['Ran the ‘old 30 racks busy', ''],
    ['Cleared the hall. Kept 30 racks busy', 'Kept'],
    ['Grew sales! 30 racks busy', ''],
    ['Grew sales – 30 racks busy', ''],
    ['Grew sales,then 30 racks busy', ''],
    ['Wrote Node.js for 30 racks busy', 'Node.js for'],
    ['Grew the team’s 30 racks busy', 'the team’s'],
    ['Built C++ tools on 30 racks busy', 'tools on'],
    ['Moved 1,200 of 30 racks busy', '1,200 of'],
    [`Did ${'x'.repeat(61)} 30 racks busy`, ''],
  ])('takes as lead-in the words right before the number: %s', (text, lead) => {
    expect(drafts(text, count('30', 'racks'))).toMatchObject([{ lead }]);
  });

  it('takes the lead-in at the number that the counted words follow', () => {
    const text = 'Trained 12 staff and ran 12 sites';

    expect(drafts(text, count('12', 'sites'))).toMatchObject([{ lead: 'and ran' }]);
  });

  it('lists a draft once', () => {
    const text = 'Then cut costs and risk by 30%';
    const found = drafts(
      text,
      change('costs', '30%'),
      change('Costs', '30%'),
      change('risk', '30%'),
    );

    expect(found).toMatchObject([{ subject: 'costs' }, { subject: 'risk' }]);
  });
});

type Reading = [text: string, result: Result];

// Each pair differs only in what its rule is about, so that no other rule drops the first
describe('results that are dropped', () => {
  it.each<[string, Reading, Reading]>([
    [
      'a number that isn’t there',
      ['Then cut costs by a lot', change('costs', '30%')],
      ['Then cut costs by 30%', change('costs', '30%')],
    ],
    [
      'a number in words',
      ['Trained four technicians well', count('four', 'technicians')],
      ['Trained 4 technicians well', count('4', 'technicians')],
    ],
    [
      'no number',
      ['Then cut costs by 30%', change('costs', '')],
      ['Then cut costs by 30%', change('costs', '30%')],
    ],
    [
      'the start of a longer number',
      ['Then cut costs by 1,200', change('costs', '1')],
      ['Then cut costs by 1,200', change('costs', '1,200')],
    ],
    [
      'the end of a longer number',
      ['Then cut costs by 1,200', change('costs', '200')],
      ['Then cut costs by 1,200', change('costs', '1,200')],
    ],
    [
      '"30%" in "130%"',
      ['Then cut costs by 130%', change('costs', '30%')],
      ['Then cut costs by 130%', change('costs', '130%')],
    ],
    [
      'a number with a mark before it',
      ['Then cut costs by ~30%', change('costs', '30%')],
      ['Then cut costs by 30%', change('costs', '30%')],
    ],
    [
      'a number without its sign',
      ['Then cut costs by $12,000', change('costs', '12,000')],
      ['Then cut costs by $12,000', change('costs', '$12,000')],
    ],
    [
      'a number without its "%"',
      ['Then cut costs by 30%', change('costs', '30')],
      ['Then cut costs by 30%', change('costs', '30%')],
    ],
    [
      'a number without its "+"',
      ['Ran 120+ switches daily', count('120', 'switches')],
      ['Ran 120+ switches daily', count('120+', 'switches')],
    ],
    [
      'a number without its unit of time',
      ['Then cut runtime by 45 minutes', change('runtime', '45')],
      ['Then cut runtime by 45 minutes', change('runtime', '45 minutes')],
    ],
    [
      'a number without its "%" written apart',
      ['Then cut churn by 30 % overall', change('churn', '30')],
      ['Then cut churn by 30 overall', change('churn', '30')],
    ],
    [
      'a number without its "x" written apart',
      ['Then raised speed by 3 x overall', change('speed', '3')],
      ['Then raised speed by 3 overall', change('speed', '3')],
    ],
    [
      'a number without its scale before a hyphen',
      ['Then cut a $5 million-dollar cost', change('cost', '$5')],
      ['Then cut a $5 dollar-only cost', change('cost', '$5')],
    ],
    [
      'a number without its unit in short',
      ['Then cut runtime by 45 hrs', change('runtime', '45')],
      ['Then cut runtime by 45 files', change('runtime', '45')],
    ],
    [
      'a number without the currency before it',
      ['Then cut costs by USD 500', change('costs', '500')],
      ['Then cut costs by all 500', change('costs', '500')],
    ],
    [
      'a number without the sign apart from it',
      ['Then cut costs by $ 500', change('costs', '500')],
      ['Then cut costs by # 500', change('costs', '500')],
    ],
    [
      'a number without its scale',
      ['Then cut costs by $5 million', change('costs', '$5')],
      ['Then cut costs by $5 monthly', change('costs', '$5')],
    ],
    [
      'a number without its points',
      ['Then cut churn by 30 percentage points', change('churn', '30')],
      ['Then cut churn by 30 points', change('churn', '30')],
    ],
    [
      'a change of "or more"',
      ['Then cut costs by 30%+', change('costs', '30%+')],
      ['Then cut costs by 30%+', count('30%+', 'costs')],
    ],
    [
      'a range that ends in "or more"',
      ['Then grew teams from 10 to 40+', range('teams', '10', '40+')],
      ['Then grew teams from 10 to 40', range('teams', '10', '40')],
    ],
    [
      'a range of two units',
      ['Then cut runtime from 2 hours to 30 minutes', range('runtime', '2 hours', '30 minutes')],
      [
        'Then cut runtime from 45 minutes to 30 minutes',
        range('runtime', '45 minutes', '30 minutes'),
      ],
    ],
    [
      'a range whose first value is cut off its unit',
      ['Then cut runtime from 2 hours to 30', range('runtime', '2', '30')],
      ['Then cut runtime from 2 to 30', range('runtime', '2', '30')],
    ],
    [
      'a range with one value that isn’t there',
      ['Then cut runtime from 40 to 5', range('runtime', '40', '6')],
      ['Then cut runtime from 40 to 5', range('runtime', '40', '5')],
    ],
  ])('drops %s', (_, dropped, kept) => {
    expect(read(...dropped)).toMatchObject({ results: [], drafts: [] });
    expect(drafts(...kept)).toHaveLength(1);
  });

  const held: Accomplishment['metrics'] = [
    {
      type: 'change',
      id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01',
      direction: 'decrease',
      subject: 'load time',
      by: 30,
      unit: '%',
      period: null,
    },
  ];
  const found = [change('page load time', '30%'), count('12', 'teams')];
  const beside = (text: string, metrics: Accomplishment['metrics']) =>
    detailsOf({ results: found, skills: [] }, line(text, { metrics }), {
      dictionary: [],
      record: [],
    });

  it('drops a draft that the fact already holds, by its amounts', () => {
    const text = 'Then cut page load time by 30% for 12 teams';

    expect(beside(text, held).drafts).toMatchObject([{ type: 'count', value: 12 }]);
    expect(beside(text, []).drafts).toHaveLength(2);
  });

  it('drops a result that the fact already holds, by its amounts', () => {
    const text = 'Reduced page load time by 30% for 12 teams';

    expect(beside(text, held).results).toEqual([]);
    expect(beside(text, []).results).toHaveLength(1);
  });

  it('suggests no result and no draft for a quoted line', () => {
    const text = 'Reduced page load time by 30% for 12 teams';
    const reply = { results: found, skills: [] };
    const known = { dictionary: [], record: [] };

    expect(detailsOf(reply, line(text), known)).toMatchObject({
      results: [expect.anything()],
      drafts: [expect.anything()],
    });
    expect(detailsOf(reply, line(text, { use: 'quote_only' }), known)).toMatchObject({
      results: [],
      drafts: [],
    });
  });
});

describe('a second result with the same amount', () => {
  const twice = 'Reduced page load time by 30% while cutting costs by 30%';
  const load = change('page load time', '30%');
  const costs = change('costs', '30%');
  const metric = (subject: string): Accomplishment['metrics'][number] => ({
    type: 'change',
    id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01',
    direction: 'decrease',
    subject,
    by: 30,
    unit: '%',
    period: null,
  });
  const holding = (text: string, subjects: string[], ...found: Result[]) =>
    detailsOf({ results: found, skills: [] }, line(text, { metrics: subjects.map(metric) }), {
      dictionary: [],
      record: [],
    });

  it('is offered beside a ticked one when the line holds the amount once more', () => {
    const found = read(twice, load, costs);

    expect(ticked(found)).toEqual(['reduced page load time by 30%']);
    expect(found.drafts).toMatchObject([{ subject: 'costs' }]);
    expect(read('Reduced page load time by 30% for costs', load, costs).drafts).toEqual([]);
  });

  it('keeps one of two identical readings, however often the line holds the amount', () => {
    // not placed: a word that the line doesn't have in this field
    const unplaced = change('Page load time', '30%', { what: 'more' });

    const found = read(twice, load, unplaced, load, costs, costs);

    expect(ticked(found)).toEqual(['reduced page load time by 30%']);
    expect(found.drafts).toMatchObject([{ subject: 'costs' }]);
  });

  it('is offered beside one that the fact holds when the line holds the amount once more', () => {
    const text = 'Then cut page load time by 30% while cutting costs by 30%';

    expect(holding(text, ['load time'], costs).drafts).toMatchObject([{ subject: 'costs' }]);
    expect(holding('Then cut costs by 30%', ['load time'], costs).drafts).toEqual([]);
    expect(holding(text, ['load time', 'errors'], load, costs).drafts).toEqual([]);
  });

  it('is not the one that the fact holds, offered again', () => {
    const found = holding(twice, ['page load time'], load, costs);

    expect(found.results).toEqual([]);
    expect(found.drafts).toMatchObject([{ subject: 'costs' }]);
  });

  it('is not ticked when the fact holds its amount, as it may be that one in other words', () => {
    const found = holding(twice, ['load time'], load, costs);

    expect(found.results).toEqual([]);
    expect(found.drafts).toMatchObject([{ subject: 'page load time' }, { subject: 'costs' }]);
  });

  it('is offered, however many readings there are of the first one', () => {
    const text = 'Reduced page load time by 30% in a year while cutting costs by 30%';

    const found = read(text, load, count('30%', 'in a year'), costs);

    expect(ticked(found)).toEqual(['reduced page load time by 30%']);
    expect(found.drafts).toMatchObject([{ what: 'in a year' }, { subject: 'costs' }]);
  });

  it('is not offered for two ticked readings of one number', () => {
    const counted = count('30%', 'in a year');
    const text = 'Reduced page load time by 30% in a year';
    expect(ticked(read(text, counted))).toHaveLength(1);

    expect(ticked(read(text, change('page load time', '30%'), counted))).toEqual([
      'reduced page load time by 30%',
    ]);
  });

  it('needs both values of a range once more', () => {
    const builds = range('build time', '40', '5');
    const tests = range('test time', '40', '5');
    const both = 'Reduced build time from 40 to 5 while cutting test time from 40 to 5';

    const found = read(both, builds, tests);

    expect(found.results).toHaveLength(1);
    expect(found.drafts).toMatchObject([{ subject: 'test time' }]);
    const one = 'Reduced build time from 40 to 5 while cutting test time for 40 users';
    expect(read(one, builds, tests).drafts).toEqual([]);
  });
});

describe('skills', () => {
  it('are ticked when the dictionary or the record knows them', () => {
    expect(
      skills('Ran k8s and Ansible with SNMP', ['k8s', 'Ansible', 'SNMP'], { record: ['ansible'] }),
    ).toEqual([
      { name: 'k8s', sure: true },
      { name: 'Ansible', sure: true },
      { name: 'SNMP', sure: false },
    ]);
  });

  it('are written as the line writes them', () => {
    expect(skills('Scripts in Python', ['python'])).toEqual([{ name: 'Python', sure: true }]);
  });

  type Named = [text: string, found: string[], fact?: string[]];

  // each pair differs only in what its rule is about
  it.each<[string, Named, Named]>([
    [
      'that the line doesn’t name',
      ['Wrote scripts', ['Python']],
      ['Wrote Python scripts', ['Python']],
    ],
    ['that are a part of a word', ['Used JavaScript', ['Java']], ['Used Java Script', ['Java']]],
    ['that are cut at their marks', ['Wrote C++ code', ['C']], ['Wrote C code', ['C']]],
    ['that are empty or no name', ['Wrote -- code', ['', ' ', '--']], ['Wrote -x code', ['-x']]],
    [
      'that are too long',
      [`Used ${'x'.repeat(101)}`, ['x'.repeat(101)]],
      [`Used ${'x'.repeat(100)}`, ['x'.repeat(100)]],
    ],
    [
      'that the fact has',
      ['Ran Kubernetes', ['Kubernetes'], ['k8s']],
      ['Ran Kubernetes', ['Kubernetes'], ['Python']],
    ],
  ])('drops those %s', (_, dropped, kept) => {
    const named = ([text, found, fact]: Named) => skills(text, found, { fact });

    expect(named(dropped)).toEqual([]);
    expect(named(kept)).toHaveLength(1);
  });

  it('lists a skill once, whatever name it goes by', () => {
    expect(skills('Ran k8s, that is Kubernetes', ['k8s', 'Kubernetes', 'k8s'])).toEqual([
      { name: 'k8s', sure: true },
    ]);
  });
});
