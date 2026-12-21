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

// The longest {...} in a text whose prose has braces of its own, or undefined when one never closes. It is
// never a part of another one: a piece of a broken or cut-off reply must not pass for the reply.
function longestBraces(text: string): string | undefined {
  let longest: string | undefined;
  let start = text.indexOf('{');
  while (start !== -1) {
    const end = objectEnd(text, start);
    if (end === -1) {
      return undefined;
    }
    if (longest === undefined || end - start > longest.length) {
      longest = text.slice(start, end);
    }
    start = text.indexOf('{', end);
  }
  return longest;
}

// Whether the object at `start` is the first element of a list
function isListElement(text: string, start: number): boolean {
  return text.slice(0, start).trimEnd().endsWith('[');
}

// Reads the JSON object out of a model reply that was only asked for JSON: Markdown fences and any
// prose around the object are dropped. A list of objects is refused: one of them is not the reply. Unknown keys are kept here; the task's Zod schema strips them.
export function parsePromptedJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) {
    throw new JSONParseError({ text, cause: new Error('the reply holds no JSON object') });
  }
  if (isListElement(text, start)) {
    throw new JSONParseError({ text, cause: new Error('the reply is a list, not an object') });
  }
  const candidate = text.slice(start, end + 1);
  try {
    return JSON.parse(candidate);
  } catch (cause) {
    const longest = longestBraces(candidate);
    if (
      longest !== undefined &&
      longest !== candidate &&
      !isListElement(candidate, candidate.indexOf(longest))
    ) {
      try {
        return JSON.parse(longest);
      } catch {
        // the first error describes the whole reply better
      }
    }
    throw new JSONParseError({ text: candidate, cause });
  }
}
