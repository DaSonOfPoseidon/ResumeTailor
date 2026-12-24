import {
  ClearingEvidence,
  CodeCheckResult,
  ResumeDocument,
  Unit,
  ValidatorVersions,
  VerifierResult,
} from '@resumetailor/shared';
import {
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { zjsonb } from '../zjsonb.js';
import { application, jobPostingRevision } from './postings.js';

export const suggestionStatusEnum = pgEnum('suggestion_status', ['open', 'accepted', 'discarded']);

// The resume that is being worked on for an application. It changes in place, and its revision counts the
// changes.
export const documentDraft = pgTable(
  'document_draft',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .unique()
      .references(() => application.id),
    // the posting that the draft was made for
    jobPostingRevisionId: uuid('job_posting_revision_id').notNull(),
    revision: integer('revision').notNull().default(1),
    document: zjsonb('document', ResumeDocument).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // named here: the default name is longer than Postgres keeps
    foreignKey({
      name: 'document_draft_posting_revision_fk',
      columns: [table.jobPostingRevisionId],
      foreignColumns: [jobPostingRevision.id],
    }),
  ],
);

// A model's text that came too late: the unit was edited meanwhile, and the user decides
export const draftSuggestion = pgTable(
  'draft_suggestion',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => documentDraft.id),
    // a unit within the draft's document
    unitId: uuid('unit_id').notNull(),
    // the unit's revision that the text was made for
    unitRevision: integer('unit_revision').notNull(),
    text: text('text').notNull(),
    factRevisionIds: zjsonb('fact_revision_ids', Unit.shape.supportingFactRevisionIds).notNull(),
    status: suggestionStatusEnum('status').notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('draft_suggestion_draft_idx').on(table.draftId)],
);

// What was checked and approved of one revision of a unit. Every edit of the unit deletes its rows.
export const unitValidation = pgTable(
  'unit_validation',
  {
    draftId: uuid('draft_id')
      .notNull()
      .references(() => documentDraft.id),
    unitId: uuid('unit_id').notNull(),
    unitRevision: integer('unit_revision').notNull(),
    codeResults: zjsonb('code_results', z.array(CodeCheckResult)).notNull(),
    verifierClaims: zjsonb('verifier_claims', VerifierResult),
    clearingEvidence: zjsonb('clearing_evidence', ClearingEvidence),
    validatorVersions: zjsonb('validator_versions', ValidatorVersions).notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.draftId, table.unitId, table.unitRevision] })],
);
