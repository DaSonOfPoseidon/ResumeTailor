import { z } from 'zod';

// What the code checks of a unit's text can find
export const CodeCheckCode = z.enum([
  'evidence_invalid',
  'quote_changed',
  'number_unsupported',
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

// What the second model found of one claim of a unit's text
export const ClaimStatus = z.enum(['supported', 'exaggerated', 'unsupported']);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

export const Claim = z.object({
  text: z.string(),
  status: ClaimStatus,
  // the facts that the checker named, of those it was given
  factRevisionIds: z.array(z.uuid()),
  // it also named one that it was not given
  unknownFact: z.boolean(),
  explanation: z.string(),
});
export type Claim = z.infer<typeof Claim>;

export const VerifierResult = z.object({
  // of what the checker was given: it says nothing about another line, job title or fact
  inputSha256: z.string(),
  claims: z.array(Claim),
});
export type VerifierResult = z.infer<typeof VerifierResult>;

// The fact, and a result of it, that the user pointed to for a claim that the checker flagged
export const Clearing = z.object({
  claim: z.int().nonnegative(),
  factRevisionId: z.uuid(),
  metricId: z.uuid().nullable(),
});
export type Clearing = z.infer<typeof Clearing>;
export const ClearingEvidence = z.array(Clearing);

// What a stored check was made with
export const ValidatorVersions = z.object({
  codeChecks: z.int(),
  prompt: z.int(),
  modelConfigRevisionId: z.uuid(),
});
export type ValidatorVersions = z.infer<typeof ValidatorVersions>;

export type ClaimResponse = Claim & {
  // whether it still stands against the unit: not for a supported claim, and not for a cleared one
  flagged: boolean;
  clearedBy: Omit<Clearing, 'claim'> | null;
};

// One thing that stops a unit's approval, or a draft from being finished
export type TruthProblem = {
  code: CodeCheckCode | 'not_checked' | 'claim_flagged' | 'not_approved';
  // the place in the text, or null when it is about the unit as a whole
  quote: string | null;
  message: string;
};

export type UnitTruth = {
  // null until the checker has read this text, under this job title, against these facts
  claims: ClaimResponse[] | null;
  // empty when the unit may be approved
  problems: TruthProblem[];
  // null when it is not approved, or the approval no longer counts
  approvedAt: string | null;
  // the model that checked it is the one that is set to write drafts, so it may pass its own mistakes
  sameModelAsWriter: boolean;
};
