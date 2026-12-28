import * as z from 'zod';
import type { FactPayload } from './facts.js';
import type { RunResponse } from './uploads.js';

// What an import and the record hold twice, and what the user says to it

// What an import did, once it is done
export type ImportCounts = {
  // the facts that it added
  added: number;
  // its entries that were in the record already
  alreadyThere: number;
  // how many of those got new details to approve
  toApprove: number;
};
// null while the run is not done
export type ImportResultResponse = { result: ImportCounts | null };

export type DoubleFact = {
  factId: string;
  // the newest revision when it was shown, which a decision is based on; the payload may be the older one in use
  basedOnRevisionId: string;
  // the version whose payload this is
  shownRevisionId: string;
  containerId: string | null;
  payload: FactPayload;
  inUse: boolean;
};
export type DoublesResponse = {
  // the newest comparison of lines, if there was one
  run: Pick<RunResponse, 'id' | 'status'> | null;
  // things that are in the record twice or more, each with the one that a merge keeps, and with what that one
  // says after the merge and its approval, which is its own payload where nothing is added
  merges: { keep: DoubleFact; others: DoubleFact[]; merged: FactPayload }[];
  // pairs of achievement lines that may say the same, the first being the one in use, or else the older
  lines: { first: DoubleFact; second: DoubleFact }[];
  // the jobs and projects with lines that are not compared yet
  toCompare: number;
};

export const MergeDoublesRequest = z.object({
  keepFactId: z.uuid(),
  otherFactIds: z.array(z.uuid()),
  // the newest revision of each of those facts, as they were shown
  basedOnRevisionIds: z.array(z.uuid()),
  // and the version of each that was shown, which a decision changes without a new revision
  shownRevisionIds: z.array(z.uuid()),
});
export type MergeDoublesRequest = z.infer<typeof MergeDoublesRequest>;
// the pending revision of the kept fact with what the others added to it, if they added anything
export type MergeDoublesResponse = { proposedRevisionId: string | null };

const shownLine = z.object({
  factId: z.uuid(),
  basedOnRevisionId: z.uuid(),
  shownRevisionId: z.uuid(),
});
export const DecideLinesRequest = z.object({
  first: shownLine,
  second: shownLine,
  // which stays in the record; the other is retired
  keep: z.enum(['both', 'first', 'second']),
});
export type DecideLinesRequest = z.infer<typeof DecideLinesRequest>;
