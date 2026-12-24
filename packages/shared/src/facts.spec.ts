import { z } from 'zod';
import {
  ConfirmedContact,
  FactPayload,
  graduationOf,
  Metric,
  missingParts,
  PartialDate,
  Period,
  startOf,
} from './facts.js';

const id = '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01';
const change = {
  type: 'change',
  id,
  direction: 'decrease',
  subject: 'page load time',
  by: 30,
  unit: '%',
  period: null,
};
const fromTo = {
  type: 'from_to',
  id,
  subject: 'build time',
  from: 40,
  to: 5,
  unit: 'min',
  period: null,
};
const count = {
  type: 'count',
  id,
  lead: 'serving',
  value: 1200,
  atLeast: false,
  unit: null,
  what: 'users',
  period: null,
};
const accomplishment = {
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Cut page load time by 30%',
  use: 'free',
  action: 'cut',
  object: 'page load time',
  method: null,
  context: null,
  skills: ['TypeScript'],
  period: null,
  metrics: [change],
};

describe('dates', () => {
  it('keep the precision of the source', () => {
    expect(PartialDate.parse('2021')).toBe('2021');
    expect(PartialDate.parse('2021-03')).toBe('2021-03');
    for (const bad of ['2021-13', '2021-00', '03/2021', '21', '2021-3', 'present']) {
      expect(PartialDate.safeParse(bad).success, bad).toBe(false);
    }
  });

  it.each([
    ['2020', '2021', true],
    ['2020-05', '2020', true],
    ['2020-05', '2020-04', false],
    ['2021', '2020-12', false],
    ['2020', 'present', true],
    [null, null, true],
  ])('a period from %s to %s is valid: %s', (start, end, valid) => {
    expect(Period.safeParse({ start, end }).success).toBe(valid);
  });
});

describe('FactPayload', () => {
  it('puts text on one line and refuses what the database would', () => {
    const parsed = FactPayload.parse({ ...accomplishment, text: '  Cut page\n load  time ' });
    expect(parsed).toMatchObject({ text: 'Cut page load time' });
    for (const text of ['   ', 'a\u0000b', 'a\ud800b', 'x'.repeat(1001)]) {
      expect(FactPayload.safeParse({ ...accomplishment, text }).success).toBe(false);
    }
  });

  it('refuses two metrics with one id', () => {
    const metrics = [change, { ...count, id }];
    expect(FactPayload.safeParse({ ...accomplishment, metrics }).success).toBe(false);
  });

  it('keeps the parts of an accomplishment, each on one line and within its length', () => {
    expect(
      FactPayload.parse({ ...accomplishment, method: '  by adding\n a cache ' }),
    ).toMatchObject({
      method: 'by adding a cache',
    });
    for (const [part, max] of [
      ['action', 60],
      ['object', 200],
      ['method', 300],
      ['context', 200],
    ] as const) {
      const accepts = (value: unknown) =>
        FactPayload.safeParse({ ...accomplishment, [part]: value }).success;
      expect([accepts(null), accepts('x'.repeat(max))], part).toEqual([true, true]);
      expect([accepts(''), accepts('x'.repeat(max + 1)), accepts(undefined)], part).toEqual([
        false,
        false,
        false,
      ]);
    }
  });

  it('says whether an accomplishment may be reworded', () => {
    const accepts = (use: unknown) => FactPayload.safeParse({ ...accomplishment, use }).success;
    expect([accepts('free'), accepts('quote_only')]).toEqual([true, true]);
    expect([accepts(undefined), accepts('quoted')]).toEqual([false, false]);
  });

  it('asks a model for no JSON Schema keyword that providers refuse', () => {
    const schema = JSON.stringify(z.toJSONSchema(FactPayload, { io: 'input' }));
    expect(schema).not.toMatch(/"(minLength|maxLength|maxItems|minItems)"/);
  });
});

describe('a project', () => {
  const project = {
    kind: 'project',
    schemaVersion: 1,
    name: 'Sample Tool',
    period: { start: '2022', end: 'present' },
    url: null,
  };
  const accepts = (change: object) => FactPayload.safeParse({ ...project, ...change }).success;

  it('keeps its name, dates and link', () => {
    const url = 'https://code.example.org/sample/tool?tab=readme#use';
    expect(FactPayload.parse({ ...project, url })).toEqual({ ...project, url });
    expect(accepts({ url: 'HTTP://example.org' })).toBe(true);
    expect(accepts({ period: { start: null, end: null } })).toBe(true);
  });

  it('needs a name and says what its dates and link are', () => {
    for (const change of [
      { name: '' },
      { name: null },
      { name: 'x'.repeat(201) },
      { period: null },
      { period: { start: '2022', end: '2021' } },
      { url: undefined },
      { url: '' },
    ]) {
      expect(accepts(change), JSON.stringify(change)).toBe(false);
    }
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript://example.org/%0Aalert(1)',
    'data:text/html,hello',
    'file:///etc/passwd',
    'ftp://example.org/tool',
    'example.org/tool',
    '//example.org/tool',
    // without the slashes, a browser reads it as a path of the page it is on
    'https:example.org',
    'https://',
    'https://exa mple.org',
    // a name or password in a link would be stored and shown
    'https://robin:secret@example.org',
    'https://robin@example.org',
  ])('takes no link but a web address: %s', (url) => {
    expect(accepts({ url })).toBe(false);
  });

  it('takes a link of at most 500 characters', () => {
    const url = (length: number) => 'https://example.org/'.padEnd(length, 'x');
    expect([accepts({ url: url(500) }), accepts({ url: url(501) })]).toEqual([true, false]);
  });
});

describe('Metric', () => {
  const accepts = (metric: object) => Metric.safeParse(metric).success;

  it.each([
    ['change', change],
    ['from_to', fromTo],
    ['count', count],
  ])('keeps a %s result, with and without a time span', (_type, metric) => {
    expect(Metric.parse(metric)).toEqual(metric);
    expect(accepts({ ...metric, period: 'in 6 months' })).toBe(true);
    expect(accepts({ ...metric, period: '' })).toBe(false);
    expect(accepts({ ...metric, period: 'x'.repeat(101) })).toBe(false);
    expect(accepts({ ...metric, id: 'first' })).toBe(false);
    expect(accepts({ ...metric, type: 'absolute' })).toBe(false);
  });

  it('takes no number that is negative, not finite or too large to be kept exactly', () => {
    for (const bad of [-1, -0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, '30', null]) {
      expect(accepts({ ...change, by: bad }), `by ${bad}`).toBe(false);
      expect(accepts({ ...fromTo, from: bad }), `from ${bad}`).toBe(false);
      expect(accepts({ ...fromTo, to: bad }), `to ${bad}`).toBe(false);
      expect(accepts({ ...count, value: bad }), `value ${bad}`).toBe(false);
    }
    expect(accepts({ ...count, value: Number.MAX_SAFE_INTEGER })).toBe(true);
    expect(accepts({ ...change, by: 0.0000001 })).toBe(true);
  });

  it('takes 0 for a count or an end of a range, but not as the amount of a change', () => {
    expect(accepts({ ...count, value: 0 })).toBe(true);
    expect(accepts({ ...fromTo, from: 0 })).toBe(true);
    expect(accepts({ ...fromTo, to: 0 })).toBe(true);
    expect(accepts({ ...change, by: 0 })).toBe(false);
  });

  it('refuses a range that goes nowhere', () => {
    expect(accepts({ ...fromTo, from: 5, to: 5 })).toBe(false);
  });

  it('needs the words of its kind, and no unit', () => {
    expect(accepts({ ...count, unit: '$' })).toBe(true);
    expect(accepts({ ...count, unit: '' })).toBe(false);
    expect(accepts({ ...count, unit: undefined })).toBe(false);
    expect(accepts({ ...change, unit: null })).toBe(true);
    expect(accepts({ ...change, unit: '' })).toBe(false);
    expect(accepts({ ...change, subject: null })).toBe(false);
    expect(accepts({ ...change, direction: 'absolute' })).toBe(false);
    expect(accepts({ ...count, lead: '' })).toBe(false);
    // whether it is "or more" is always said
    expect(accepts({ ...count, atLeast: true })).toBe(true);
    expect(accepts({ ...count, atLeast: undefined })).toBe(false);
    expect(accepts({ ...count, atLeast: 'true' })).toBe(false);
    expect(accepts({ ...count, lead: 'x'.repeat(61) })).toBe(false);
    expect(accepts({ ...count, what: '' })).toBe(false);
  });
});

describe('missingParts', () => {
  const missing = (change: object) =>
    missingParts(FactPayload.parse({ ...accomplishment, ...change }));

  it('names the action and the object that a free accomplishment lacks', () => {
    expect(missing({})).toEqual([]);
    expect(missing({ action: null })).toEqual(['action']);
    expect(missing({ object: null })).toEqual(['object']);
    expect(missing({ action: null, object: null })).toEqual(['action', 'object']);
  });

  it('asks nothing of a line that is only quoted, or of another kind of fact', () => {
    expect(missing({ use: 'quote_only', action: null, object: null })).toEqual([]);
    expect(
      missingParts({ kind: 'skill_claim', schemaVersion: 1, skill: 'Go', detail: null }),
    ).toEqual([]);
  });
});

describe('ConfirmedContact', () => {
  it('needs the name', () => {
    const rest = { emails: [], phones: [], addressLines: [], urls: [] };
    expect(ConfirmedContact.safeParse({ ...rest, name: ' ' }).success).toBe(false);
    expect(ConfirmedContact.safeParse({ ...rest, name: 'Robin Sample' }).success).toBe(true);
  });
});

describe('graduationOf', () => {
  it.each([
    [{ start: '2026-12', end: null }, '2026-12'],
    [{ start: null, end: '2026-12' }, '2026-12'],
    [{ start: '2022', end: '2026' }, null],
    [{ start: '2022', end: 'present' }, null],
    [{ start: null, end: 'present' }, null],
    [{ start: null, end: null }, null],
  ])('takes a single date of %o for the graduation', (period, graduation) => {
    expect(graduationOf(period)).toBe(graduation);
  });
});

describe('startOf', () => {
  const period = (start: string | null, end: string | null) => ({ start, end });

  it.each([
    ['the start of a job', { kind: 'employment', period: period('2099-01', null) }, '2099-01'],
    ['both dates of an education', { kind: 'education', period: period('2025', '2029') }, '2025'],
    [
      'a study that goes on',
      { kind: 'education', period: period('2025-09', 'present') },
      '2025-09',
    ],
    ['the issue of a certification', { kind: 'certification', issued: '2099-02' }, '2099-02'],
    // the single date of an education is its graduation, whichever end holds it
    [
      'a graduation stored as a start',
      { kind: 'education', period: period('2099-05', null) },
      null,
    ],
    ['a graduation stored as an end', { kind: 'education', period: period(null, '2099-05') }, null],
    ['work without dates of its own', { kind: 'accomplishment', period: null }, null],
    ['a claim, which has no dates', { kind: 'skill_claim' }, null],
  ])('reads %s', (_, payload, start) => {
    expect(startOf(payload as FactPayload)).toBe(start);
  });
});
