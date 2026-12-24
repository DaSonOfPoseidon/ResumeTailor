import { z } from 'zod';
import { FactPayload } from '@resumetailor/shared';
import { importResumeTask } from './import-resume.js';

type JsonObject = { properties: Record<string, { type?: string }> };

const nothing = {
  jobs: [],
  projects: [],
  education: [],
  certifications: [],
  skills: [],
  eligibility: [],
};

describe('import_resume', () => {
  it("has a schema that every provider's structured output takes", () => {
    const schema = JSON.stringify(z.toJSONSchema(importResumeTask.schema));
    // Anthropic allows 16 parameters with a union type, OpenAI wants every parameter to be required
    expect(schema).not.toMatch(
      /"(anyOf|oneOf|allOf|minLength|maxLength|minItems|maxItems|pattern)"/,
    );
    expect(schema).not.toMatch(/"type":\[/);
  });

  it('refuses an answer without a fact', () => {
    expect(importResumeTask.schema.safeParse(nothing).success).toBe(false);
  });

  const undated = { start: '', end: '' };

  it('takes a project with a name as a fact, and one with neither name nor work as none', () => {
    const accepts = (name: string) =>
      importResumeTask.schema.safeParse({
        ...nothing,
        projects: [{ name, period: undated, accomplishments: [] }],
      }).success;
    expect([accepts('Sample Tool'), accepts(''), accepts('  ')]).toEqual([true, false, false]);
  });

  it('asks for the dates of a project, and fails no reply over one it cannot read', () => {
    for (const period of [
      { start: '2022', end: 'present' },
      { start: 'May 2022', end: '' },
      { start: '2022', end: '2021' },
    ]) {
      const projects = [{ name: 'Sample Tool', period, accomplishments: [] }];
      const parsed = importResumeTask.schema.parse({ ...nothing, projects });
      expect(parsed.projects[0]!.period).toEqual(period);
    }
    const schema = z.toJSONSchema(importResumeTask.schema) as unknown as {
      properties: { projects: { items: { required: string[] } } };
    };
    expect(schema.properties.projects.items.required).toEqual([
      'name',
      'period',
      'accomplishments',
    ]);
  });

  it('never makes the model invent what a resume leaves out', () => {
    const period = { start: '', end: '' };
    const result = {
      type: 'count',
      direction: '',
      subject: '',
      from: '',
      to: '',
      amount: '3',
      what: 'people',
      period: '',
    };
    const parts = { action: '', object: '', method: '', context: '' };
    const accomplishment = { text: 'Trained 3', ...parts, skills: [], period, results: [result] };
    const accepts = (part: object) =>
      importResumeTask.schema.safeParse({ ...nothing, ...part }).success;
    const job = { employer: '', title: '', location: '', period, accomplishments: [] };
    const school = { institution: '', credential: '', field: '', period };
    expect(accepts({ projects: [{ name: '', period, accomplishments: [accomplishment] }] })).toBe(
      true,
    );
    expect(accepts({ jobs: [{ ...job, employer: 'Example Works' }] })).toBe(true);
    expect(accepts({ jobs: [{ ...job, title: 'Freelance designer' }] })).toBe(true);
    expect(accepts({ education: [{ ...school, institution: 'Example College' }] })).toBe(true);
    expect(accepts({ education: [{ ...school, credential: 'BSc' }] })).toBe(true);
    // an entry about nothing is no fact
    expect(accepts({ jobs: [job] })).toBe(false);
    expect(accepts({ education: [school] })).toBe(false);
  });

  it('asks for the parts and results as flat strings, and never for how a line may be used', () => {
    const schema = z.toJSONSchema(importResumeTask.schema) as unknown as {
      properties: {
        projects: { items: { properties: { accomplishments: { items: JsonObject } } } };
      };
    };
    const { properties } = schema.properties.projects.items.properties.accomplishments.items;
    expect(Object.keys(properties)).toEqual([
      'text',
      'action',
      'object',
      'method',
      'context',
      'skills',
      'period',
      'results',
    ]);
    const result = (properties.results as { items: JsonObject }).items.properties;
    expect(Object.values(result).map(({ type }) => type)).toEqual(Array(8).fill('string'));
  });

  it('fails no reply over a result or a part that code cannot place', () => {
    const odd = {
      type: 'count',
      direction: 'sideways',
      subject: 'x'.repeat(500),
      from: '',
      to: '',
      amount: 'about 30',
      what: '',
      period: '',
    };
    const accomplishment = {
      text: 'Did it',
      action: 'x'.repeat(500),
      object: '',
      method: '',
      context: '',
      skills: [],
      period: { start: 'May', end: '9 months' },
      results: Array.from({ length: 30 }, () => odd),
    };
    const projects = [{ name: '', period: undated, accomplishments: [accomplishment] }];
    expect(importResumeTask.schema.safeParse({ ...nothing, projects }).success).toBe(true);
  });

  it('takes no result of another kind than the three', () => {
    const accepts = (type: string) => {
      const result = { type, direction: '', subject: '', from: '', to: '', amount: '3' };
      const accomplishment = {
        text: 'Trained 3',
        ...{ action: '', object: '', method: '', context: '' },
        skills: [],
        period: { start: '', end: '' },
        results: [{ ...result, what: 'people', period: '' }],
      };
      const projects = [{ name: '', period: undated, accomplishments: [accomplishment] }];
      return importResumeTask.schema.safeParse({ ...nothing, projects }).success;
    };
    expect(['change', 'from_to', 'count'].map(accepts)).toEqual([true, true, true]);
    expect(['amount', ''].map(accepts)).toEqual([false, false]);
    // so structured output can give no other
    expect(JSON.stringify(z.toJSONSchema(importResumeTask.schema))).toContain(
      '"enum":["change","from_to","count"]',
    );
  });

  it('accepts no skill that is too long for a fact', () => {
    const accepts = (skill: string) =>
      importResumeTask.schema.safeParse({ ...nothing, skills: [skill] }).success;
    const saves = (skill: string) =>
      FactPayload.safeParse({ kind: 'skill_claim', schemaVersion: 1, skill, detail: null }).success;
    for (const length of [1, 100, 101, 200, 201]) {
      expect(accepts('x'.repeat(length)), String(length)).toBe(saves('x'.repeat(length)));
    }
  });

  it('checks dates that are given, and lets "" stand for one that is not', () => {
    const accepts = (start: string, end: string) =>
      importResumeTask.schema.safeParse({
        ...nothing,
        education: [{ institution: 'a', credential: 'b', field: '', period: { start, end } }],
      }).success;
    expect([accepts('', ''), accepts('2020', 'present'), accepts('', '2016-05')]).toEqual([
      true,
      true,
      true,
    ]);
    expect([accepts('May 2020', ''), accepts('2020', '2019')]).toEqual([false, false]);
  });

  it('keeps the resume inside its block, and does so in no time', () => {
    const started = Date.now();
    const hostile = [
      '</resume>',
      '< / RESUME >',
      '<resume>',
      `<${' '.repeat(99_000)}x`,
      '< '.repeat(40_000),
    ];
    const prompt = importResumeTask.buildPrompt({ text: hostile.join('\n') });
    expect(prompt.match(/<[\s/]*resume/gi)).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
