import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  ConfirmedContact,
  ContainerKind,
  Decision,
  FactKind,
  FactPayload,
  FactSource,
  FactSuggestion,
  Gap,
} from '@resumetailor/shared';
import { zjsonb } from '../zjsonb.js';

export const factKindEnum = pgEnum('fact_kind', FactKind.enum);
export const factStatusEnum = pgEnum('fact_status', ['active', 'retired']);
export const containerKindEnum = pgEnum('container_kind', ContainerKind.enum);
export const decisionEnum = pgEnum('fact_decision', Decision.enum);
export const gapEnum = pgEnum('fact_gap', Gap.enum);

// now() is the same for a whole transaction, and an import's facts are shown in the order of the resume
const clock = sql`clock_timestamp()`;

// The one applicant this app is for
export const profile = pgTable(
  'profile',
  {
    id: smallint('id').primaryKey().default(1),
    contact: zjsonb('contact', ConfirmedContact).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('profile_single_row', sql`${table.id} = 1`)],
);

// A job, project or school. It only groups facts; its dates are in the facts.
export const container = pgTable('container', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: containerKindEnum('kind').notNull(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(clock),
});

export const fact = pgTable(
  'fact',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: factKindEnum('kind').notNull(),
    containerId: uuid('container_id').references(() => container.id),
    status: factStatusEnum('status').notNull().default('active'),
    // the approved revision in use; null until one is approved
    currentRevisionId: uuid('current_revision_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(clock),
  },
  (table) => [
    index('fact_container_idx').on(table.containerId),
    // both columns, so a fact can't point at another fact's revision
    foreignKey({
      name: 'fact_current_revision_fk',
      columns: [table.id, table.currentRevisionId],
      foreignColumns: [factRevision.factId, factRevision.id],
    }),
  ],
);

// Append-only (db/immutability.ts)
export const factRevision = pgTable(
  'fact_revision',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    factId: uuid('fact_id')
      .notNull()
      .references((): AnyPgColumn => fact.id),
    // 1, 2, 3... within the fact
    number: integer('number').notNull(),
    payload: zjsonb('payload', FactPayload).notNull(),
    source: zjsonb('source', FactSource).notNull(),
    previousRevisionId: uuid('previous_revision_id').references((): AnyPgColumn => factRevision.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('fact_revision_fact_id_key').on(table.factId, table.id),
    unique('fact_revision_number_key').on(table.factId, table.number),
  ],
);

// Append-only. A revision without a decision is pending, and it is decided at most once.
export const factRevisionDecision = pgTable('fact_revision_decision', {
  id: uuid('id').primaryKey().defaultRandom(),
  revisionId: uuid('revision_id')
    .notNull()
    .unique()
    .references(() => factRevision.id),
  decision: decisionEnum('decision').notNull(),
  note: text('note'),
  decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
});

// What a model on the user's network read out of one revision's line. It is no fact and nothing rests on it:
// a newer revision has none until its line is read.
export const factSuggestion = pgTable('fact_suggestion', {
  revisionId: uuid('revision_id')
    .primaryKey()
    .references(() => factRevision.id),
  details: zjsonb('details', FactSuggestion).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// A gap of a fact that the user has nothing to add for, so it isn't asked about again
export const factGapDismissal = pgTable(
  'fact_gap_dismissal',
  {
    factId: uuid('fact_id')
      .notNull()
      .references(() => fact.id),
    gap: gapEnum('gap').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.factId, table.gap] })],
);

// What a model on the user's network said of two achievement lines of one job or project: whether they describe
// the same work. It is kept for the two revisions, so a changed line is compared again.
export const lineComparison = pgTable(
  'line_comparison',
  {
    firstRevisionId: uuid('first_revision_id')
      .notNull()
      .references(() => factRevision.id),
    secondRevisionId: uuid('second_revision_id')
      .notNull()
      .references(() => factRevision.id),
    same: boolean('same').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.firstRevisionId, table.secondRevisionId] })],
);

// What the user said of two achievement lines: that both stay, so they are not shown as a pair again, or which of
// them was dropped as the double, so no import brings it back
export const lineDecision = pgTable(
  'line_decision',
  {
    firstFactId: uuid('first_fact_id')
      .notNull()
      .references(() => fact.id),
    secondFactId: uuid('second_fact_id')
      .notNull()
      .references(() => fact.id),
    // null where both stay
    droppedFactId: uuid('dropped_fact_id').references(() => fact.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.firstFactId, table.secondFactId] })],
);

// The dictionary that says which names mean the same skill
export const skill = pgTable(
  'skill',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    canonical: text('canonical').notNull(),
    synonyms: text('synonyms').array().notNull().default([]),
  },
  (table) => [uniqueIndex('skill_canonical_key').on(sql`lower(${table.canonical})`)],
);
