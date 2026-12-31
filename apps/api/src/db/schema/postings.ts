import {
  ItemAssessment,
  PostingAnalysis,
  PostingFlag,
  Score,
  ScoringWeights,
} from '@resumetailor/shared';
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { zjsonb } from '../zjsonb.js';
import { fact } from './facts.js';

export const assessmentSourceEnum = pgEnum('assessment_source', ['analysis', 'answer']);
export const gapAnswerEnum = pgEnum('gap_answer', ['met', 'partial', 'not_met']);

export const jobPosting = pgTable('job_posting', {
  id: uuid('id').primaryKey().defaultRandom(),
  url: text('url'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// Append-only (db/immutability.ts): what was pasted, and the text that was made of it
export const jobPostingRevision = pgTable(
  'job_posting_revision',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobPostingId: uuid('job_posting_id')
      .notNull()
      .references(() => jobPosting.id),
    number: integer('number').notNull(),
    raw: text('raw').notNull(),
    text: text('text').notNull(),
    flags: zjsonb('flags', z.array(PostingFlag)).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('job_posting_revision_number_key').on(table.jobPostingId, table.number)],
);

export const application = pgTable('application', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobPostingRevisionId: uuid('job_posting_revision_id')
    .notNull()
    .references(() => jobPostingRevision.id),
  // null until the posting is analyzed. Its requirements keep their ids, so an answer stays with its question.
  analysis: zjsonb('analysis', PostingAnalysis),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// The weights behind a score. Append-only: other weights are a new version.
export const scoringVersion = pgTable('scoring_version', {
  id: uuid('id').primaryKey().defaultRandom(),
  number: integer('number').notNull().unique(),
  weights: zjsonb('weights', ScoringWeights).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// One calculation of an application's score. A new calculation is a new row.
export const strengthAssessment = pgTable(
  'strength_assessment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => application.id),
    number: integer('number').notNull(),
    source: assessmentSourceEnum('source').notNull(),
    // what the model said, and what became of it with the user's answers and the code's own checks
    fromModel: zjsonb('from_model', z.array(ItemAssessment)).notNull(),
    items: zjsonb('items', z.array(ItemAssessment)).notNull(),
    score: zjsonb('score', Score).notNull(),
    scoringVersionId: uuid('scoring_version_id')
      .notNull()
      .references(() => scoringVersion.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('strength_assessment_number_key').on(table.applicationId, table.number)],
);

// The user's yes or no to a requirement that an application form asks, for one application. It is no fact,
// and supports nothing in a document.
export const formAnswer = pgTable(
  'form_answer',
  {
    applicationId: uuid('application_id')
      .notNull()
      .references(() => application.id),
    // a requirement of the application's analysis
    itemId: uuid('item_id').notNull(),
    // finds the answer again as a suggestion for another application, where it can (postings/form-key.ts)
    key: text('key'),
    answer: boolean('answer').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.itemId] }),
    index('form_answer_key_idx').on(table.key),
  ],
);

// A requirement that the approved facts say nothing about
export const gapQuestion = pgTable(
  'gap_question',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => application.id),
    // a requirement of the application's analysis
    itemId: uuid('item_id').notNull(),
    question: text('question').notNull(),
    answer: gapAnswerEnum('answer'),
    // the fact that shows it, for "met" and "partial"
    factId: uuid('fact_id').references(() => fact.id),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
  },
  (table) => [
    unique('gap_question_item_key').on(table.applicationId, table.itemId),
    index('gap_question_fact_idx').on(table.factId),
  ],
);
