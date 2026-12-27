import { type FactPayload, Metric } from './facts.js';
import { DismissGapsRequest, FactSuggestion, FillFactRequest, gapsOf } from './gaps.js';

const id = '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01';
const change: Metric = {
  type: 'change',
  id,
  direction: 'decrease',
  subject: 'page load time',
  by: 30,
  unit: '%',
  period: null,
};
const none = { start: null, end: null };

type Kind<K extends FactPayload['kind']> = Extract<FactPayload, { kind: K }>;
const did = (fields: Partial<Kind<'accomplishment'>> = {}): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Cut page load time by 30% with TypeScript',
  use: 'free',
  action: 'cut',
  object: 'page load time',
  method: null,
  context: null,
  skills: ['TypeScript'],
  period: null,
  metrics: [change],
  ...fields,
});
const job = (fields: Partial<Kind<'employment'>> = {}): FactPayload => ({
  kind: 'employment',
  schemaVersion: 1,
  employer: 'Example Works',
  title: 'Engineer',
  location: null,
  period: { start: '2020', end: null },
  ...fields,
});
const project = (fields: Partial<Kind<'project'>> = {}): FactPayload => ({
  kind: 'project',
  schemaVersion: 1,
  name: 'Sample Tool',
  period: { start: '2022', end: null },
  url: 'https://code.example.org/sample',
  ...fields,
});
const school = (fields: Partial<Kind<'education'>> = {}): FactPayload => ({
  kind: 'education',
  schemaVersion: 1,
  institution: 'Example College',
  credential: 'BSc',
  field: null,
  period: { start: null, end: '2016' },
  ...fields,
});
const certificate = (fields: Partial<Kind<'certification'>> = {}): FactPayload => ({
  kind: 'certification',
  schemaVersion: 1,
  name: 'Sample Certificate',
  issuer: 'Example Board',
  issued: '2021',
  expires: null,
  ...fields,
});

describe('gapsOf', () => {
  it.each([
    ['a complete accomplishment', did(), []],
    ['one without a verb', did({ action: null }), ['parts']],
    ['one without results', did({ metrics: [], text: 'Cut page load time' }), ['results']],
    [
      'one with a number that no result holds',
      did({ text: 'Cut page load time by 30% for 12 teams' }),
      ['results'],
    ],
    ['one without skills', did({ skills: [] }), ['skills']],
    [
      'a bare one',
      did({ action: null, object: null, metrics: [], skills: [] }),
      ['parts', 'results', 'skills'],
    ],
    [
      'a quoted line, which is asked for its skills only',
      did({ use: 'quote_only', action: null, object: null, metrics: [], skills: [] }),
      ['skills'],
    ],
    ['a quoted line with skills', did({ use: 'quote_only', metrics: [] }), []],
    ['a complete job', job(), []],
    ['a job without an employer', job({ employer: null }), ['employer']],
    ['a job without a title', job({ title: null }), ['title']],
    ['a job without a start', job({ period: { start: null, end: 'present' } }), ['dates']],
    ['a complete project', project(), []],
    ['a project with an end only', project({ period: { start: null, end: '2023' } }), []],
    ['a project with no date and no link', project({ period: none, url: null }), ['dates', 'link']],
    ['a school with its graduation', school(), []],
    ['a school without an institution', school({ institution: null }), ['institution']],
    ['a school without a credential', school({ credential: null }), ['credential']],
    ['a school without a date', school({ period: none }), ['dates']],
    ['a complete certificate', certificate(), []],
    [
      'a certificate without them',
      certificate({ issuer: null, issued: null }),
      ['issuer', 'issued'],
    ],
    [
      'a skill claim',
      { kind: 'skill_claim', schemaVersion: 1, skill: 'Go', detail: null } as FactPayload,
      [],
    ],
    [
      'an eligibility',
      { kind: 'eligibility', schemaVersion: 1, topic: 'travel', statement: 'Yes' } as FactPayload,
      [],
    ],
  ])('says what %s lacks', (_, payload, gaps) => {
    expect(gapsOf(payload)).toEqual(gaps);
  });
});

describe('the requests', () => {
  it('takes only known gaps', () => {
    expect(DismissGapsRequest.safeParse({ gaps: ['dates', 'link'] }).success).toBe(true);
    expect(DismissGapsRequest.safeParse({ gaps: ['location'] }).success).toBe(false);
    expect(
      FillFactRequest.safeParse({ basedOnRevisionId: id, payload: did(), dismiss: [] }).success,
    ).toBe(true);
    expect(FillFactRequest.safeParse({ basedOnRevisionId: id, payload: did() }).success).toBe(
      false,
    );
  });

  const draft = { type: 'change', direction: null, subject: '', by: 30, unit: '%' };
  const counted = { type: 'count', lead: '', value: 4, atLeast: false, unit: null, what: '' };
  const ranged = { type: 'from_to', subject: 'build time', from: 40, to: 5, unit: 'min' };

  it('keeps a suggestion of results, drafts and skills', () => {
    const suggestion = {
      results: [change],
      drafts: [draft, ranged, counted],
      skills: [{ name: 'TypeScript', sure: true }],
    };
    expect(FactSuggestion.parse(suggestion)).toEqual(suggestion);
    expect(
      FactSuggestion.safeParse({ results: [], drafts: [], skills: [{ name: '', sure: true }] })
        .success,
    ).toBe(false);
  });

  it('gives a draft no direction, and takes none for a result', () => {
    const chosen = { ...draft, direction: 'increase' };
    expect(FactSuggestion.safeParse({ results: [], drafts: [chosen], skills: [] }).success).toBe(
      false,
    );
    for (const one of [draft, counted]) {
      expect(Metric.safeParse({ id, period: null, ...one }).success).toBe(false);
    }
  });
});
