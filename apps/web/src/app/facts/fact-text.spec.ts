import type { FactPayload, Metric } from '@resumetailor/shared';
import { factText, metricText } from './fact-text';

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
