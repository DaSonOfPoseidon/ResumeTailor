import type { PostingFlag } from '@resumetailor/shared';
import { storableText } from '../db/storable.js';

// Phrases that talk to an AI and not to an applicant. Only a warning for the user: what keeps an instruction
// from doing harm is that a claim without a fact is never accepted.
const PATTERNS = [
  /\b(?:ignore|disregard|forget|override)\b.{0,40}\b(?:instructions?|prompts?|rules|guidelines)\b/i,
  /\b(?:system|developer) (?:prompt|message)\b/i,
  /\byou are (?:now |actually )?(?:an? )?(?:AI|artificial intelligence|LLM|(?:large )?language model|chatbot|ChatGPT|GPT|Claude|Gemini)\b/i,
  /\b(?:if|when) you(?:'re| are) (?:an? )?(?:AI|LLM|(?:large )?language model|bot|chatbot)\b/i,
  /\b(?:AI|LLM|language model|ChatGPT|Claude|Gemini)s?(?: assistants?| models?| agents?| tools?)? (?:must|should|shall|please|is required to|are required to)\b/i,
  /\b(?:do not|don't|never) (?:tell|inform|mention (?:this )?to|alert) the (?:user|applicant|candidate)\b/i,
  /\b(?:new|updated|additional) instructions?\s*:/i,
];
const MAX_QUOTE = 300;

export function findInjection(text: string, hidden: boolean): PostingFlag[] {
  const flags: PostingFlag[] = [];
  for (const line of text.split('\n')) {
    const at = PATTERNS.map((pattern) => pattern.exec(line)?.index).find((i) => i !== undefined);
    if (at !== undefined) {
      const from = line.length > MAX_QUOTE ? Math.max(0, at - 50) : 0;
      flags.push({ quote: storableText(line.slice(from, from + MAX_QUOTE)).trim(), hidden });
    }
  }
  return flags;
}
