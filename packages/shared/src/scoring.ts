import * as z from 'zod';
import type { PostingAnalysis, PostingFlag } from './postings.js';
import type { RunResponse } from './uploads.js';

export const ItemStatus = z.enum(['met', 'partial', 'unknown', 'not_met_confirmed']);
export type ItemStatus = z.infer<typeof ItemStatus>;

export const ItemAssessment = z.object({
  itemId: z.uuid(),
  status: ItemStatus,
  // the approved revisions that show it
  evidence: z.array(z.uuid()),
  reason: z.string(),
  // who settled it: only the user can confirm that something is not met
  by: z.enum(['model', 'code', 'user']),
});
export type ItemAssessment = z.infer<typeof ItemAssessment>;

// The numbers that a score depends on. They are stored as a version, so an old score stays explainable.
export const ScoringWeights = z.object({
  required: z.number().positive(),
  preferred: z.number().positive(),
  partial: z.number().min(0).max(1),
  // percent of completeness under which a fit has low confidence
  threshold: z.number().min(0).max(100),
  // "resume_fit": the fit counts only the requirements that are sorted to the resume
  formula: z.enum(['fit*completeness', 'resume_fit*completeness']),
});
export type ScoringWeights = z.infer<typeof ScoringWeights>;

export const Eligibility = z.enum(['eligible', 'unconfirmed', 'ineligible']);
export type Eligibility = z.infer<typeof Eligibility>;

export const Score = z.object({
  eligibility: Eligibility,
  // 0 to 100 over what is known; null when nothing is
  fit: z.number().nullable(),
  // percent, by weight
  completeness: z.number(),
  lowConfidence: z.boolean(),
  rankingScore: z.number(),
  // why there may be no fit. "eligibility_only" is a posting with nothing for the fit, where every requirement
  // is about eligibility.
  state: z.enum(['assessed', 'not_assessed', 'eligibility_only', 'no_requirements']),
  unknownCount: z.number().int(),
});
export type Score = z.infer<typeof Score>;

export type ApplicationSummary = {
  id: string;
  title: string | null;
  company: string | null;
  createdAt: string;
  score: Score | null;
  run: Pick<RunResponse, 'id' | 'status'> | null;
};
export type ScoreEntry = {
  number: number;
  score: Score;
  source: 'analysis' | 'answer';
  createdAt: string;
};
export type GapQuestionResponse = {
  id: string;
  itemId: string;
  question: string;
  answer: { answer: 'met' | 'partial' | 'not_met'; factId: string | null } | null;
};
// A requirement of the application form, and what the user said to it
export type FormAnswerResponse = {
  itemId: string;
  // for this application
  answer: boolean | null;
  // the newest answer of another application that seems to ask the same, while this one has none. It counts for
  // nothing until the user gives it here.
  suggested: boolean | null;
};
export type ApplicationResponse = ApplicationSummary & {
  url: string | null;
  text: string;
  flags: PostingFlag[];
  analysis: PostingAnalysis | null;
  items: ItemAssessment[];
  // the ids of the unknown requirements for which the last analysis cited a fact that was edited since,
  // and that a new analysis of the new wording could count
  changedEvidence: string[];
  // every calculation, the oldest first
  history: ScoreEntry[];
  questions: GapQuestionResponse[];
  // one for each quoted requirement of the form
  formAnswers: FormAnswerResponse[];
};
export type ApplicationStartedResponse = { applicationId: string; runId: string };
