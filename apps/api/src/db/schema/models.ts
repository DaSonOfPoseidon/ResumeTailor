import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  GenerationSettings,
  Locality,
  ProviderKind,
  StructuredOutputMode,
} from '@resumetailor/shared';
import { zjsonb } from '../zjsonb.js';

export const providerKindEnum = pgEnum('provider_kind', ProviderKind.enum);
export const localityEnum = pgEnum('locality', Locality.enum);
export const modelConfigStatusEnum = pgEnum('model_config_status', ['active', 'retired']);
export const structuredOutputModeEnum = pgEnum('structured_output_mode', StructuredOutputMode.enum);

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
// Money is integer USD micros (1 USD = 1_000_000), never a float
const micros = (name: string) => bigint(name, { mode: 'bigint' });

export const modelProvider = pgTable('model_provider', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  kind: providerKindEnum('kind').notNull(),
  baseUrl: text('base_url'),
  apiKeyEnv: text('api_key_env'),
  locality: localityEnum('locality').notNull(),
  createdAt: createdAt(),
});

export const modelConfig = pgTable('model_config', {
  id: uuid('id').primaryKey().defaultRandom(),
  providerId: uuid('provider_id')
    .notNull()
    .references(() => modelProvider.id),
  label: text('label').notNull().unique(),
  // points at a model_config_revision row; no foreign key, to avoid a circular reference
  currentRevisionId: uuid('current_revision_id'),
  status: modelConfigStatusEnum('status').notNull().default('active'),
});

export const modelConfigRevision = pgTable('model_config_revision', {
  id: uuid('id').primaryKey().defaultRandom(),
  modelConfigId: uuid('model_config_id')
    .notNull()
    .references(() => modelConfig.id),
  modelId: text('model_id').notNull(),
  structuredOutputMode: structuredOutputModeEnum('structured_output_mode').notNull(),
  supportsSystemPrompt: boolean('supports_system_prompt').notNull(),
  contextTokens: integer('context_tokens').notNull(),
  maxOutputTokens: integer('max_output_tokens').notNull(),
  timeoutMs: integer('timeout_ms').notNull(),
  maxConcurrency: integer('max_concurrency').notNull(),
  inputPriceMicrosPerMtok: micros('input_price_micros_per_mtok').notNull(),
  outputPriceMicrosPerMtok: micros('output_price_micros_per_mtok').notNull(),
  maxCostPerCallMicros: micros('max_cost_per_call_micros').notNull(),
  monthlyBudgetMicros: micros('monthly_budget_micros'),
  malformedRetries: integer('malformed_retries').notNull().default(2),
  settings: zjsonb('settings', GenerationSettings).notNull(),
  createdAt: createdAt(),
});

export const taskModel = pgTable('task_model', {
  taskName: text('task_name').primaryKey(),
  modelConfigId: uuid('model_config_id')
    .notNull()
    .references(() => modelConfig.id),
  fallbackModelConfigIds: uuid('fallback_model_config_ids')
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`),
});

export const modelBudget = pgTable(
  'model_budget',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    modelConfigId: uuid('model_config_id')
      .notNull()
      .references(() => modelConfig.id),
    // UTC month, YYYY-MM
    period: text('period').notNull(),
    limitMicros: micros('limit_micros').notNull(),
    spentMicros: micros('spent_micros')
      .notNull()
      .default(sql`0`),
    reservedMicros: micros('reserved_micros')
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    unique('model_budget_config_period_key').on(table.modelConfigId, table.period),
    check(
      'model_budget_non_negative',
      sql`${table.spentMicros} >= 0 AND ${table.reservedMicros} >= 0`,
    ),
  ],
);

export const promptVersion = pgTable(
  'prompt_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskName: text('task_name').notNull(),
    version: integer('version').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    template: text('template').notNull(),
    templateSha256: text('template_sha256').notNull(),
    createdAt: createdAt(),
  },
  (table) => [unique('prompt_version_task_version_key').on(table.taskName, table.version)],
);
