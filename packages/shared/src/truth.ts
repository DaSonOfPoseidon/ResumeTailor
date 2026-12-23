import { z } from 'zod';

// What the code checks of a unit's text can find
export const CodeCheckCode = z.enum([
  'evidence_invalid',
  'number_unreferenced',
  'metric_mismatch',
  'name_mismatch',
  'skill_unsupported',
  'strong_verb',
]);
export type CodeCheckCode = z.infer<typeof CodeCheckCode>;

// An error blocks the unit. Only strong_verb is a warning.
export const CodeCheckResult = z.object({
  code: CodeCheckCode,
  severity: z.enum(['error', 'warning']),
  // the place in the text, or null when it is about the unit as a whole
  quote: z.string().nullable(),
  message: z.string(),
});
export type CodeCheckResult = z.infer<typeof CodeCheckResult>;
