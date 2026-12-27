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

// each suggested result as its first wording and whether it is ticked
const shown = ({ results }: FactSuggestion) =>
  results.map(({ metric, sure }) => [wordingsOf(metric)[0], sure]);
const results = (text: string, ...found: Result[]) =>
  shown(detailsOf({ results: found, skills: [] }, line(text), { dictionary: [], record: [] }));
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
  ])('are ticked: %s', (text, result, wording) => {
    expect(results(text, result)).toEqual([[wording, true]]);
  });
});

describe('results that only stand in the line', () => {
  it.each([
    [
      'Successfully reduced page load time by 30%',
      change('page load time', '30%'),
      'reduced page load time by 30%',
    ],
    ['Grew sales while then reducing costs by 10%', change('costs', '10%'), 'reduced costs by 10%'],
    [
      'Then cut page load time on mobile by 30%',
      change('page load time', '30%'),
      'reduced page load time by 30%',
    ],
    [
      'Brought build time from 40 min to 5 min',
      range('build time', '40 min', '5 min'),
      'reduced build time from 40 min to 5 min',
    ],
    [
      'Managed 120+ switches across 14 sites using SNMP',
      count('14', 'sites'),
      'Managed 120+ switches across 14 sites',
    ],
    [
      'Kept 2 labs and 30 racks within the budget',
      count('30', 'racks'),
      'Kept 2 labs and 30 racks',
    ],
  ])('are left unticked: %s', (text, result, wording) => {
    expect(results(text, result)).toContainEqual([wording, false]);
  });

  it('copies every piece from the line, whatever the case of the reply', () => {
    const found = detailsOf(
      { results: [change('Page Load Time', '30 Minutes')], skills: [] },
      line('Then cut Page load time by 30 minutes'),
      { dictionary: [], record: [] },
    );

    expect(found.results[0]!.metric).toMatchObject({
      subject: 'Page load time',
      by: 30,
      unit: 'minutes',
      period: null,
    });
  });
});

describe('results that are dropped', () => {
  it.each([
    ['a number that isn’t there', 'Reduced costs by a lot', change('costs', '30%')],
    ['a number in words', 'Trained four technicians', count('four', 'technicians')],
    ['a part of a longer number', 'Then cut costs by 1,200', change('costs', '1')],
    ['the end of a longer number', 'Then cut costs by 1,200', change('costs', '200')],
    ['a number without its sign', 'Then cut costs by $12,000', change('costs', '12,000')],
    ['a number without its "%"', 'Then cut costs by 30%', change('costs', '30')],
    ['a number without its "+"', 'Ran 120+ switches', count('120', 'switches')],
    ['a number without its unit', 'Then cut runtime by 45 minutes', change('runtime', '45')],
    ['a number without its scale', 'Then cut costs by $5 million', change('costs', '$5')],
    [
      'a number without its points',
      'Then cut churn by 30 percentage points',
      change('churn', '30'),
    ],
    ['one end of a range', 'Then cut costs by 20% to 30%', change('costs', '30%')],
    ['a qualified number', 'Then cut costs by up to 30%', change('costs', '30%')],
    ['a nearly reached number', 'Then cut costs by nearly 30%', change('costs', '30%')],
    ['a subject that isn’t there', 'Then cut costs by 30%', change('page load time', '30%')],
    ['a part of a word as subject', 'Then cut costs by 30%', change('cost', '30%')],
    ['a subject after the number', 'Made a 30% cut by 30% in costs', change('costs', '30%')],
    ['no direction', 'Then changed costs by 30%', change('costs', '30%', { direction: '' })],
    ['an empty subject', 'Then cut costs by 30%', change('', '30%')],
    [
      'two units',
      'Then cut runtime from 2 hours to 30 minutes',
      range('runtime', '2 hours', '30 minutes'),
    ],
    [
      'a unit cut off a range',
      'Then cut runtime from 2 hours to 30 minutes',
      range('runtime', '2', '30'),
    ],
    [
      'a range that isn’t there',
      'Then cut runtime from 40 at first to 5',
      range('runtime', '40', '5'),
    ],
    ['a count of something else', 'Managed 120+ switches at 14 sites', count('14', 'switches')],
    ['a count with nothing before it', '14 sites kept running', count('14', 'sites')],
    ['a count of a part of a word', 'Ran 40 users', count('40', 'user')],
    ['a count in a unit of time', 'Then saved 10 hours a week', count('10 hours', 'a week')],
    ['a count cut before its time', 'Then saved 10 hours a week', count('10', 'hours')],
    ['a count cut before "or more"', 'Served 40 users or more', count('40', 'users')],
    [
      'a direction that the line’s verb denies',
      'Then we reduced page load time by 30%',
      change('page load time', '30%', { direction: 'increase' }),
    ],
    [
      'a direction that only an unlisted verb could show',
      'Decreased costs by 10%',
      change('costs', '10%', { direction: 'increase' }),
    ],
    ['a change after a verb that isn’t listed', 'Slashed costs by 10%', change('costs', '10%')],
    [
      'a subject that another verb stands before',
      'Reduced risk and boosted costs by 10%',
      change('costs', '10%'),
    ],
    [
      'a direction that the first verb denies',
      'Reduced page load time by 30%',
      change('page load time', '30%', { direction: 'increase' }),
    ],
    ['half a bracket', 'Hosted meetups (for 40 users)', count('40', 'users')],
    ['an empty count', 'Ran 40 users', count('40', '')],
    [
      'a lead-in too long to keep',
      `${'very '.repeat(13)}long work with 40 users`,
      count('40', 'users'),
    ],
  ])('drops %s', (_, text, result) => {
    expect(results(text, result)).toEqual([]);
  });

  it('drops one that the fact already holds, by its amounts', () => {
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
    const found = detailsOf(
      {
        results: [change('page load time', '30%'), count('12', 'teams')],
        skills: [],
      },
      line('Reduced page load time by 30% for 12 teams', { metrics: held }),
      { dictionary: [], record: [] },
    );

    expect(shown(found)).toEqual([['Reduced page load time by 30% for 12 teams', false]]);
  });

  it('lists a result once, and ticked where one reading places it', () => {
    const text = 'Reduced page load time by 30%';
    expect(
      results(
        text,
        // not placed: a word that the line doesn't have in this field
        change('page load time', '30%', { what: 'more' }),
        change('page load time', '30%'),
        change('page load time', '30%'),
      ),
    ).toEqual([['reduced page load time by 30%', true]]);
  });

  it('suggests no result for a quoted line', () => {
    const found = detailsOf(
      { results: [change('page load time', '30%')], skills: [] },
      line('Reduced page load time by 30%', { use: 'quote_only' }),
      { dictionary: [], record: [] },
    );

    expect(found.results).toEqual([]);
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

  it.each([
    ['that the line doesn’t name', 'Wrote scripts', ['Python'], []],
    ['that are a part of a word', 'Used JavaScript', ['Java'], []],
    ['that are cut at their marks', 'Wrote C++ code', ['C'], []],
    ['that are empty or no name', 'Wrote -- code', ['', ' ', '--'], []],
    ['that are too long', `Used ${'x'.repeat(101)}`, ['x'.repeat(101)], []],
    ['that the fact has', 'Ran Kubernetes', ['Kubernetes'], ['k8s']],
  ])('drops those %s', (_, text, found, fact) => {
    expect(skills(text, found, { fact })).toEqual([]);
  });

  it('lists a skill once, whatever name it goes by', () => {
    expect(skills('Ran k8s, that is Kubernetes', ['k8s', 'Kubernetes', 'k8s'])).toEqual([
      { name: 'k8s', sure: true },
    ]);
  });
});
