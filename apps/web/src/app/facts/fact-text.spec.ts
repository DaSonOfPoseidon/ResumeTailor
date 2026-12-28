import type { FactPayload, Metric } from '@resumetailor/shared';
import { factFields, factText, metricText } from './fact-text';

const id = '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01';
const accomplishment: Extract<FactPayload, { kind: 'accomplishment' }> = {
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Reduced page load time by 30% for the checkout team by adding a Redis cache',
  use: 'free',
  action: 'reduced',
  object: 'page load time',
  method: 'by adding a Redis cache',
  context: 'the checkout team',
  skills: ['Redis'],
  period: null,
  metrics: [
    {
      type: 'change',
      id,
      direction: 'decrease',
      subject: 'page load time',
      by: 30,
      unit: '%',
      period: null,
    },
  ],
};

describe('factText', () => {
  it.each([
    [{ start: '2026-12', end: null }, 'Graduation Dec 2026'],
    [{ start: null, end: '2027' }, 'Graduation 2027'],
    [{ start: '2022-08', end: '2026-12' }, 'Aug 2022 to Dec 2026'],
    [{ start: null, end: 'present' }, 'to present, start not stated'],
    [{ start: null, end: null }, 'dates not stated'],
  ])('reads the single date of an education as its graduation: %o', (period, text) => {
    const school: FactPayload = {
      kind: 'education',
      schemaVersion: 1,
      institution: 'Example College',
      credential: 'BSc',
      field: null,
      period,
    };
    expect(factText(school).details).toEqual([text]);
  });

  it('shows the original line, its parts and its results in words', () => {
    expect(factText(accomplishment)).toEqual({
      main: accomplishment.text,
      details: [
        'What you did: reduced',
        'What it was: page load time',
        'How: by adding a Redis cache',
        'For whom or where: the checkout team',
        'Result: reduced page load time by 30%',
        'Skills: Redis',
      ],
    });
  });

  it('marks a line that is only quoted, and leaves out the parts it lacks', () => {
    const quoted = {
      ...accomplishment,
      use: 'quote_only' as const,
      action: null,
      object: null,
      method: null,
      context: null,
      metrics: [],
      skills: [],
    };
    expect(factText(quoted).details).toEqual(['Quote only']);
  });

  it('says what heads a project: its name, its dates and its link', () => {
    const project: FactPayload = {
      kind: 'project',
      schemaVersion: 1,
      name: 'Sample Tool',
      period: { start: '2022-03', end: 'present' },
      url: 'https://code.example.org/sample/tool',
    };
    expect(factText(project)).toEqual({
      main: 'Sample Tool',
      details: ['Mar 2022 to present', 'https://code.example.org/sample/tool'],
    });
    expect(factText({ ...project, period: { start: null, end: null }, url: null }).details).toEqual(
      ['dates not stated'],
    );
  });

  it.each<[Metric, string]>([
    [
      { type: 'from_to', id, subject: 'build time', from: 40, to: 5, unit: 'min', period: null },
      'build time from 40 min to 5 min',
    ],
    [
      {
        type: 'count',
        id,
        lead: 'serving',
        value: 1200,
        atLeast: false,
        unit: null,
        what: 'users',
        period: 'in 6 months',
      },
      'serving 1,200 users in 6 months',
    ],
    [
      {
        type: 'count',
        id,
        lead: 'secured',
        value: 50_000,
        atLeast: false,
        unit: '$',
        what: 'in grants',
        period: null,
      },
      'secured $50,000 in grants',
    ],
    [
      {
        type: 'count',
        id,
        lead: 'answering',
        value: 100,
        atLeast: true,
        unit: null,
        what: 'daily emails',
        period: null,
      },
      'answering 100+ daily emails',
    ],
    [
      {
        type: 'change',
        id,
        direction: 'increase',
        subject: 'sales',
        by: 5000,
        unit: 'USD',
        period: 'within a year',
      },
      'increased sales by $5,000 within a year',
    ],
  ])('writes a result in words: %o', (metric, words) => {
    expect(metricText(metric)).toBe(words);
  });
});

describe('factFields', () => {
  // each field with what it states, in the order that they are shown in
  const stated = (payload: FactPayload) =>
    factFields(payload).map(({ name, values }) => [name, ...values]);
  const open = { start: null, end: null };

  it.each<[string, FactPayload, string[][], string[]]>([
    [
      'a job',
      {
        kind: 'employment',
        schemaVersion: 1,
        title: 'Dispatcher',
        employer: 'Northwind',
        location: 'Springfield',
        period: { start: '2020-03', end: 'present' },
      },
      [
        ['Title', 'Dispatcher'],
        ['Employer', 'Northwind'],
        ['Dates', 'Mar 2020 to present'],
        ['Location', 'Springfield'],
      ],
      ['title', 'employer', 'location'],
    ],
    [
      'a school',
      {
        kind: 'education',
        schemaVersion: 1,
        credential: 'BSc',
        institution: 'Example College',
        field: 'Math',
        period: { start: '2019', end: null },
      },
      [
        ['Degree or course', 'BSc'],
        ['School', 'Example College'],
        ['Subject', 'Math'],
        ['Dates', 'Graduation 2019'],
      ],
      ['credential', 'institution', 'field'],
    ],
    [
      'a skill',
      { kind: 'skill_claim', schemaVersion: 1, skill: 'Go', detail: 'since 2019' },
      [
        ['Skill', 'Go'],
        ['Detail', 'since 2019'],
      ],
      ['detail'],
    ],
    [
      'a certification',
      {
        kind: 'certification',
        schemaVersion: 1,
        name: 'Example Certificate',
        issuer: 'Example Board',
        issued: '2022-05',
        expires: '2027',
      },
      [
        ['Certification', 'Example Certificate'],
        ['Issued by', 'Example Board'],
        ['Issued', 'May 2022'],
        ['Expires', '2027'],
      ],
      ['issuer', 'issued', 'expires'],
    ],
    [
      'an eligibility',
      { kind: 'eligibility', schemaVersion: 1, topic: 'travel', statement: 'Up to 20%' },
      [
        ['Topic', 'Travel'],
        ['Statement', 'Up to 20%'],
      ],
      [],
    ],
    [
      'a project',
      {
        kind: 'project',
        schemaVersion: 1,
        name: 'Sample Tool',
        period: { start: '2022', end: null },
        url: 'https://code.example.org/sample/tool',
      },
      [
        ['Project name', 'Sample Tool'],
        ['Dates', '2022 to end not stated'],
        ['Link', 'https://code.example.org/sample/tool'],
      ],
      ['url'],
    ],
  ])(
    'names the fields of %s, and leaves those it doesn’t state empty',
    (_, payload, fields, optional) => {
      expect(stated(payload)).toEqual(fields);
      const bare = {
        ...payload,
        ...Object.fromEntries(optional.map((key) => [key, null])),
        ...('period' in payload ? { period: open } : {}),
      } as FactPayload;
      // the same fields, in the same order
      expect(factFields(bare).map(({ name }) => name)).toEqual(fields.map(([name]) => name));
      const empty = factFields(bare).filter(({ values }) => values.length === 0);
      expect(empty).toHaveLength(optional.length + ('period' in payload ? 1 : 0));
    },
  );

  it('gives the results and the skills of a line as lists', () => {
    expect(stated({ ...accomplishment, skills: ['Redis', 'TypeScript'] })).toEqual([
      ['Line', accomplishment.text],
      ['What you did', 'reduced'],
      ['What it was', 'page load time'],
      ['How', 'by adding a Redis cache'],
      ['For whom or where', 'the checkout team'],
      ['Results', 'reduced page load time by 30%'],
      ['Skills', 'Redis', 'TypeScript'],
      ['Dates'],
      ['Use', 'May be reworded'],
    ]);
    const quoted: FactPayload = {
      ...accomplishment,
      use: 'quote_only',
      action: null,
      object: null,
      method: null,
      context: null,
      metrics: [],
      skills: [],
      period: { start: '2021', end: '2022' },
    };
    expect(stated(quoted)).toEqual([
      ['Line', accomplishment.text],
      ['What you did'],
      ['What it was'],
      ['How'],
      ['For whom or where'],
      ['Results'],
      ['Skills'],
      ['Dates', '2021 to 2022'],
      ['Use', 'Quote only'],
    ]);
  });
});
