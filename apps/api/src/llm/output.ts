import { JSONParseError } from 'ai';

// The index just past the object that starts at `start`, or -1 when it never closes
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (char === '\\') {
        i += 1;
      } else if (char === '"') {
        inString = false;
      }
    } else if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

type Part = { start: number; end: number };

// Where each {...} is in a text whose prose has braces of its own, or none when one never closes. None is a
// part of another one: a piece of a broken or cut-off reply must not pass for the reply.
function braces(text: string): Part[] {
  const parts: Part[] = [];
  let start = text.indexOf('{');
  while (start !== -1) {
    const end = objectEnd(text, start);
    if (end === -1) {
      return [];
    }
    parts.push({ start, end });
    start = text.indexOf('{', end);
  }
  return parts;
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Whether the part of the text from `start` to `end` is in a list: a "[" before it is still open, or a "]"
// after it closes one that opened before
function isInList(text: string, start: number, end: number): boolean {
  let open = 0;
  for (const char of text.slice(0, start)) {
    open = char === '[' ? open + 1 : char === ']' ? Math.max(open - 1, 0) : open;
  }
  if (open > 0) {
    return true;
  }
  for (const char of text.slice(end)) {
    open = char === '[' ? open + 1 : char === ']' ? open - 1 : open;
    if (open < 0) {
      return true;
    }
  }
  return false;
}

// Reads the JSON object out of a model reply that was only asked for JSON: Markdown fences and any
// prose around the object are dropped. A reply with a list of objects, or with several different ones, is
// refused: nothing says which of them is the answer. Unknown keys are kept here; the task's Zod schema
// strips them.
export function parsePromptedJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}') + 1;
  if (start === -1 || end <= start) {
    throw new JSONParseError({ text, cause: new Error('the reply holds no JSON object') });
  }
  const refuse = (cause: unknown) => new JSONParseError({ text: text.slice(start, end), cause });
  const isList = new Error('the reply is a list, not an object');
  let failure: unknown = isList;
  if (!isInList(text, start, end)) {
    try {
      return JSON.parse(text.slice(start, end));
    } catch (error) {
      failure = error;
    }
  }
  const parts = braces(text).map((part) => {
    const source = text.slice(part.start, part.end);
    return { part, source, value: tryParse(source) };
  });
  // braces that start like an object but don't parse may be the answer, broken: nothing else stands in for it
  if (parts.some(({ source, value }) => value === undefined && /^\{\s*"/.test(source))) {
    throw refuse(failure);
  }
  // "{}" and "{name}" in the prose are no answer
  const found = parts.filter(({ value }) => value !== undefined && JSON.stringify(value) !== '{}');
  if (new Set(found.map(({ value }) => JSON.stringify(value))).size > 1) {
    throw refuse(new Error('the reply holds more than one JSON object'));
  }
  if (found.length === 0) {
    throw refuse(failure);
  }
  const { part, value } = found[0]!;
  if (isInList(text, part.start, part.end)) {
    throw refuse(isList);
  }
  return value;
}
