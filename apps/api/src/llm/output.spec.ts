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

  it('finds the object behind prose that has braces of its own', () => {
    expect(parsePromptedJson('Filling in the {echo} field: {"ok":true,"echo":"hi"}')).toEqual({
      ok: true,
      echo: 'hi',
    });
    expect(parsePromptedJson('{"ok":true,"echo":"a } b"}\nI kept {} empty.')).toEqual({
      ok: true,
      echo: 'a } b',
    });
  });

  it('never takes a part of a broken or cut-off object for the reply', () => {
    for (const reply of [
      '{"ok":true,"nested":{"ok":true,"echo":"inner"},}',
      '{"ok":true,"nested":{"ok":true,"echo":"inner"},"echo":"cut o',
      'See {echo}: {"ok":true,"nested":{"ok":true,"echo":"inner"},"echo":"cut o',
      '{"ok":true,"list":[{"ok":true,"echo":"a"}],} and {"x":1}',
    ]) {
      expect(() => parsePromptedJson(reply)).toThrow();
    }
  });

  it('does not take an element of a list for the reply', () => {
    for (const reply of [
      '[{"ok":true,"echo":"a"},{"ok":true,"ec',
      '[{"ok":true,"echo":"a"}]',
      'Here {two}:\n[\n  {"ok":true,"echo":"a"},\n  {"ok":true,"echo":"b"}\n]',
    ]) {
      expect(() => parsePromptedJson(reply)).toThrow();
    }
    // also when a later element is the longest, whatever the list holds
    for (const reply of [
      'Here {two}: [{"ok":true}, {"ok":true,"echo":"longer"}]',
      'Here {two}: [{"ok":true}, {"ok":true,"echo":"longer"}, {"ok":tr}',
      'Here {two}: ["a", 1, {"ok":true,"echo":"b"}, null]',
      'Here {two}: ["a]", {"ok":true,"echo":"b"}]',
      'Here {two}: [[1], {"ok":true,"echo":"b"}',
    ]) {
      expect(() => parsePromptedJson(reply)).toThrow();
    }
    // brackets in the prose are no list
    expect(parsePromptedJson('[draft {x}] {"ok":true} [1]')).toEqual({ ok: true });
    expect(parsePromptedJson('[draft] {"ok":true}')).toEqual({ ok: true });
  });

  it('does not choose between two different objects', () => {
    for (const reply of [
      'For example {"ok":true,"echo":"a long example"}. My answer: {"ok":true,"echo":"b"}',
      '{"ok":true,"echo":"b"}\n\nInstead of {"ok":false,"echo":"something longer"}',
    ]) {
      expect(() => parsePromptedJson(reply)).toThrow(/more than one/);
    }
    // the same one twice is one answer, and braces that are no JSON don't count
    expect(parsePromptedJson('{"ok":true}\nAgain, as {asked}: { "ok": true }')).toEqual({
      ok: true,
    });
  });

  it('gives up quickly on a reply that is all braces', () => {
    const started = performance.now();
    expect(() => parsePromptedJson(`${'{'.repeat(200_000)}}`)).toThrow();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
