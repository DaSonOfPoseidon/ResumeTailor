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
  it('shows the original line, its parts and its results in words', () => {
    expect(factText(accomplishment)).toEqual({
      main: accomplishment.text,
      details: [
        'What you did: reduced',
        'What it was: page load time',
        'How: by adding a Redis cache',
        'For whom or where: the checkout team',
        'Result: 30% reduction in page load time',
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
      '$5,000 increase in sales within a year',
    ],
  ])('writes a result in words: %o', (metric, words) => {
    expect(metricText(metric)).toBe(words);
  });
});
