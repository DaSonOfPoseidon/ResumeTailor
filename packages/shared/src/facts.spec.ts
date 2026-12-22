import { z } from 'zod';
import { ConfirmedContact, FactPayload, PartialDate, Period } from './facts.js';

const metric = (id: string) => ({
  id,
  value: 30,
  unit: '%',
  direction: 'decrease',
  subject: 'page load time',
  period: null,
  scope: null,
});
const accomplishment = {
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Cut page load time by 30%',
  skills: ['TypeScript'],
  period: null,
  metrics: [metric('3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01')],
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
    const [only] = accomplishment.metrics;
    expect(FactPayload.safeParse({ ...accomplishment, metrics: [only, only] }).success).toBe(false);
  });

  it('asks a model for no JSON Schema keyword that providers refuse', () => {
    const schema = JSON.stringify(z.toJSONSchema(FactPayload, { io: 'input' }));
    expect(schema).not.toMatch(/"(minLength|maxLength|maxItems|minItems)"/);
  });
});

describe('ConfirmedContact', () => {
  it('needs the name', () => {
    const rest = { emails: [], phones: [], addressLines: [], urls: [] };
    expect(ConfirmedContact.safeParse({ ...rest, name: ' ' }).success).toBe(false);
    expect(ConfirmedContact.safeParse({ ...rest, name: 'Robin Sample' }).success).toBe(true);
  });
});
