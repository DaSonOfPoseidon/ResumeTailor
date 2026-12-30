import * as z from 'zod';
import { ConfirmedContact } from './facts.js';
import type { AwaitingUserReason, ContactInfo } from './llm.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export type UploadResponse = {
  fileId: string;
  text: string;
  // a guess, for the user to correct
  contact: ContactInfo;
  // what heads the user's resumes now; null before the first import
  savedContact: ConfirmedContact | null;
};

export const ImportRequest = z.object({
  fileId: z.uuid(),
  // what the file holds, and what is taken out of its text
  contact: ConfirmedContact,
  // whether it also takes the place of the saved contact details
  replaceContact: z.boolean().default(false),
});
export type ImportRequest = z.infer<typeof ImportRequest>;
export type RunStartedResponse = { runId: string };
// the imports that still run or wait for the user, the newest first
export type OpenImportsResponse = { runs: Pick<RunResponse, 'id' | 'status'>[] };

export const ResumeRunRequest = z.object({
  // the revision of the external model that the user was shown and allows for the waiting step
  approveExternalRevisionId: z.uuid().optional(),
});
export type ResumeRunRequest = z.infer<typeof ResumeRunRequest>;

export type RunResponse = {
  id: string;
  kind: string;
  subjectId: string | null;
  status: 'queued' | 'running' | 'awaiting_user' | 'succeeded' | 'failed' | 'cancelled';
  awaiting: AwaitingUserReason | null;
  steps: { name: string; status: string; error: string | null }[];
};
