import { JSONParseError } from 'ai';

// How many places to look for the object when the prose around it has braces too
const MAX_STARTS = 50;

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

// The longest JSON object in a text whose prose has braces of its own, or undefined
function findObject(text: string): unknown {
  let best: { length: number; value: unknown } | undefined;
  let start = text.indexOf('{');
  for (let tries = 0; start !== -1 && tries < MAX_STARTS; tries += 1) {
    const end = objectEnd(text, start);
    let next = start + 1;
    if (end !== -1) {
      try {
        const value: unknown = JSON.parse(text.slice(start, end));
        if (best === undefined || end - start > best.length) {
          best = { length: end - start, value };
        }
        next = end;
      } catch {
        // not JSON: an object may still start inside it
      }
    }
    start = text.indexOf('{', next);
  }
  return best?.value;
}

// Reads the JSON object out of a model reply that was only asked for JSON: Markdown fences and any
// prose around the object are dropped. Unknown keys are kept here; the task's Zod schema strips them.
export function parsePromptedJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) {
    throw new JSONParseError({ text, cause: new Error('the reply holds no JSON object') });
  }
  const candidate = text.slice(start, end + 1);
  try {
    return JSON.parse(candidate);
  } catch (cause) {
    const found = findObject(candidate);
    if (found !== undefined) {
      return found;
    }
    throw new JSONParseError({ text: candidate, cause });
  }
}
