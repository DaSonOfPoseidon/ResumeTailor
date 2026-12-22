import { describe, expect, it } from 'vitest';
import { GapAnswerRequest } from './postings.js';

const degree = {
  kind: 'education',
  schemaVersion: 1,
  institution: 'Example University',
  credential: 'BSc',
  field: null,
  period: { start: null, end: null },
};
const skill = { kind: 'skill_claim', schemaVersion: 1, skill: 'Go', detail: null };
const id = '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01';
const answer = (rest: object) => GapAnswerRequest.safeParse({ answer: 'met', ...rest });

describe('GapAnswerRequest', () => {
  it('takes a container, none, or the name of a new school', () => {
    expect(answer({ containerId: id, payload: degree }).success).toBe(true);
    expect(answer({ containerId: null, payload: skill }).success).toBe(true);
    expect(answer({ newSchool: ' Example  University ', payload: degree }).data).toMatchObject({
      newSchool: 'Example University',
    });
  });

  it('refuses both a container and a new school, and neither', () => {
    for (const containerId of [id, null]) {
      expect(answer({ containerId, newSchool: 'Example', payload: degree }).success).toBe(false);
    }
    expect(answer({ payload: degree }).success).toBe(false);
  });

  it('takes a new school only for education, with a name like any container', () => {
    expect(answer({ newSchool: 'Example', payload: skill }).success).toBe(false);
    for (const newSchool of ['  ', 'x'.repeat(201), 'a\u0000b', null]) {
      expect(answer({ newSchool, payload: degree }).success).toBe(false);
    }
  });
});
