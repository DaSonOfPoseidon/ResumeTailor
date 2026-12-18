import { JSONParseError } from 'ai';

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
    throw new JSONParseError({ text: candidate, cause });
  }
}
