import { z } from 'zod';
import type { ResumeDocument } from './documents.js';
import { FactPayload } from './facts.js';
import { PostingAnalysis } from './postings.js';
import { Score } from './scoring.js';
import { Claim, Clearing, CodeCheckResult, ValidatorVersions } from './truth.js';

// What a finalized version keeps beside its document. A stored version never changes, so each of these says its
// schema version: a later change can still read the rows that are there.

// a fact revision as it was, with its payload
export const EvidenceFact = z.object({
  factId: z.uuid(),
  revisionId: z.uuid(),
  containerId: z.uuid().nullable(),
  payload: FactPayload,
});
export type EvidenceFact = z.infer<typeof EvidenceFact>;

export const VersionEvidence = z.object({
  schemaVersion: z.literal(1),
  // the fact that gives each entry its heading
  entries: z.array(z.object({ entryId: z.uuid(), facts: z.array(EvidenceFact) })),
  // the facts that each unit cites, and those that cleared a flag of it
  units: z.array(z.object({ unitId: z.uuid(), facts: z.array(EvidenceFact) })),
});
export type VersionEvidence = z.infer<typeof VersionEvidence>;

// The analysis of the posting, as a copy: a later analysis replaces the application's
export const VersionAnalysis = z.object({
  schemaVersion: z.literal(1),
  analysis: PostingAnalysis,
});
export type VersionAnalysis = z.infer<typeof VersionAnalysis>;

export const VersionScore = z.object({ schemaVersion: z.literal(1), score: Score });
export type VersionScore = z.infer<typeof VersionScore>;

// What the checks and the user found of each unit
export const VersionValidation = z.object({
  schemaVersion: z.literal(1),
  units: z.array(
    z.object({
      unitId: z.uuid(),
      unitRevision: z.int().positive(),
      codeResults: z.array(CodeCheckResult),
      claims: z.array(
        Claim.extend({
          flagged: z.boolean(),
          clearedBy: Clearing.pick({ factRevisionId: true, metricId: true }).nullable(),
        }),
      ),
      validatorVersions: ValidatorVersions,
      approvedAt: z.iso.datetime(),
    }),
  ),
});
export type VersionValidation = z.infer<typeof VersionValidation>;

// The model config revisions of the calls that wrote and checked the text, as far as the records say
export const VersionModels = z.object({
  schemaVersion: z.literal(1),
  calls: z.array(z.object({ taskName: z.string(), modelConfigRevisionId: z.uuid() })),
});
export type VersionModels = z.infer<typeof VersionModels>;

export type FinalizeResponse = {
  versionId: string;
  number: number;
  // what did not stop the version, and the user may still want to know
  warnings: string[];
};

export type VersionSummary = {
  id: string;
  // 1, 2, ... for each application
  number: number;
  createdAt: string;
  pageCount: number;
  // the revision of the draft that it was made from
  draftRevision: number;
  // a fact that the version rests on is no longer the one in use
  factsChanged: boolean;
};

export type VersionResponse = VersionSummary & {
  applicationId: string;
  document: ResumeDocument;
  evidence: VersionEvidence;
  postingRevisionId: string;
  postingTextSha256: string;
  // null when the posting was not analyzed, or the application had no score
  analysis: VersionAnalysis | null;
  score: VersionScore | null;
  scoringVersionId: string | null;
  templateVersionId: string;
  rendererVersion: string;
  validation: VersionValidation;
  models: VersionModels;
};
