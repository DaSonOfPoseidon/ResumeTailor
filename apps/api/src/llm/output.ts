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

// Where the longest {...} is in a text whose prose has braces of its own, or undefined when one never closes.
// It is never a part of another one: a piece of a broken or cut-off reply must not pass for the reply.
function longestBraces(text: string): { start: number; end: number } | undefined {
  let longest: { start: number; end: number } | undefined;
  let start = text.indexOf('{');
  while (start !== -1) {
    const end = objectEnd(text, start);
    if (end === -1) {
      return undefined;
    }
    if (longest === undefined || end - start > longest.end - longest.start) {
      longest = { start, end };
    }
    start = text.indexOf('{', end);
  }
  return longest;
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
// prose around the object are dropped. A list of objects is refused: one of them is not the reply.
// Unknown keys are kept here; the task's Zod schema strips them.
export function parsePromptedJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}') + 1;
  if (start === -1 || end <= start) {
    throw new JSONParseError({ text, cause: new Error('the reply holds no JSON object') });
  }
  let cause: unknown = new Error('the reply is a list, not an object');
  for (const part of [{ start, end }, longestBraces(text)]) {
    if (part === undefined || isInList(text, part.start, part.end)) {
      continue;
    }
    try {
      return JSON.parse(text.slice(part.start, part.end));
    } catch (error) {
      cause = error;
    }
  }
  throw new JSONParseError({ text: text.slice(start, end), cause });
}
