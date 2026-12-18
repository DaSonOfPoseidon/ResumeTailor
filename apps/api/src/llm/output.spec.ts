import { parsePromptedJson } from './output.js';

describe('parsePromptedJson', () => {
  it('parses fenced JSON with surrounding prose', () => {
    expect(
      parsePromptedJson('Here:\n```json\n{"ok":true,"echo":"x","extra":1}\n```\nHope that helps'),
    ).toEqual({ ok: true, echo: 'x', extra: 1 });
  });

  it('parses bare JSON', () => {
    expect(parsePromptedJson('{"a":{"b":[1,2]}}')).toEqual({ a: { b: [1, 2] } });
  });

  it('throws a JSONParseError when there is no object or it is broken', () => {
    expect(() => parsePromptedJson('no json here')).toThrow(/no JSON object/);
    expect(() => parsePromptedJson('{"a": ')).toThrow();
    expect(() => parsePromptedJson('{"a": 1,}')).toThrow();
  });
});
