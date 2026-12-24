import {
  ResumeDocument,
  VersionAnalysis,
  VersionEvidence,
  VersionModels,
  VersionScore,
  VersionValidation,
} from '@resumetailor/shared';
import { foreignKey, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { zjsonb } from '../zjsonb.js';
import { documentDraft } from './documents.js';
import { storedFile } from './files.js';
import { application, jobPostingRevision, scoringVersion } from './postings.js';
import { templateVersion } from './templates.js';

// A finalized resume, with everything that it rests on. Append-only (db/immutability.ts).
export const documentVersion = pgTable(
  'document_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => application.id),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => documentDraft.id),
    // 1, 2, 3... within the application
    number: integer('number').notNull(),
    draftRevision: integer('draft_revision').notNull(),
    // of all that it records of the draft, much of which can change while the draft does not
    basisSha256: text('basis_sha256').notNull(),
    document: zjsonb('document', ResumeDocument).notNull(),
    evidence: zjsonb('evidence', VersionEvidence).notNull(),
    jobPostingRevisionId: uuid('job_posting_revision_id').notNull(),
    postingTextSha256: text('posting_text_sha256').notNull(),
    analysis: zjsonb('analysis', VersionAnalysis),
    score: zjsonb('score', VersionScore),
    scoringVersionId: uuid('scoring_version_id').references(() => scoringVersion.id),
    templateVersionId: uuid('template_version_id')
      .notNull()
      .references(() => templateVersion.id),
    // the renderer that made the file
    rendererVersion: text('renderer_version').notNull(),
    validation: zjsonb('validation', VersionValidation).notNull(),
    models: zjsonb('models', VersionModels).notNull(),
    // the PDF, a stored_file that the version owns
    fileId: uuid('file_id')
      .notNull()
      .unique()
      .references(() => storedFile.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // a revision of a draft is finalized once while nothing that a version records changes
    unique('document_version_basis_key').on(table.draftId, table.draftRevision, table.basisSha256),
    unique('document_version_number_key').on(table.applicationId, table.number),
    // named here: the default name is longer than Postgres keeps
    foreignKey({
      name: 'document_version_posting_revision_fk',
      columns: [table.jobPostingRevisionId],
      foreignColumns: [jobPostingRevision.id],
    }),
  ],
);
