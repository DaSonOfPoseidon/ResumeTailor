import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  describeAwaitingReason,
  type BackupStatusResponse,
  type BudgetResponse,
  type CreateModelRequest,
  type CreateProviderRequest,
  type ModelResponse,
  type ProviderResponse,
  type RevisionInput,
  type RevisionResponse,
  type SetTaskModelRequest,
  type TaskModelResponse,
  type TestConnectionResult,
} from '@resumetailor/shared';
import { APICallError } from 'ai';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { ENV, type Env } from '../config/env.js';
import type { Db } from '../db/client.js';
import { aiCall } from '../db/schema/llm.js';
import { backupRun } from '../db/schema/backup.js';
import {
  modelBudget,
  modelConfig,
  modelConfigRevision,
  modelProvider,
  taskModel,
} from '../db/schema/models.js';
import { DB } from '../jobs/jobs.module.js';
import { readProviderKey } from '../llm/api-key.js';
import { currentPeriod } from '../llm/budget.js';
import {
  AwaitingUserError,
  isNetworkError,
  MalformedOutputError,
  MissingApiKeyError,
  PermanentTaskError,
} from '../llm/errors.js';
import { LlmService, TASKS } from '../llm/llm.module.js';
import { assertLocality } from '../llm/locality.js';
import { connectionTestTask } from '../llm/tasks/connection-test.js';

// how long "Test connection" waits for a model that is busy with other calls
const TEST_MAX_WAIT_MS = 15_000;

type RevisionRow = typeof modelConfigRevision.$inferSelect;

function toRevisionResponse(row: RevisionRow): RevisionResponse {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    modelId: row.modelId,
    structuredOutputMode: row.structuredOutputMode,
    supportsSystemPrompt: row.supportsSystemPrompt,
    contextTokens: row.contextTokens,
    maxOutputTokens: row.maxOutputTokens,
    timeoutMs: row.timeoutMs,
    maxConcurrency: row.maxConcurrency,
    inputPriceMicrosPerMtok: Number(row.inputPriceMicrosPerMtok),
    outputPriceMicrosPerMtok: Number(row.outputPriceMicrosPerMtok),
    maxCostPerCallMicros: Number(row.maxCostPerCallMicros),
    monthlyBudgetMicros: row.monthlyBudgetMicros === null ? null : Number(row.monthlyBudgetMicros),
    malformedRetries: row.malformedRetries,
    settings: row.settings,
  };
}

function revisionValues(modelConfigId: string, input: RevisionInput) {
  return {
    modelConfigId,
    modelId: input.modelId,
    structuredOutputMode: input.structuredOutputMode,
    supportsSystemPrompt: input.supportsSystemPrompt,
    contextTokens: input.contextTokens,
    maxOutputTokens: input.maxOutputTokens,
    timeoutMs: input.timeoutMs,
    maxConcurrency: input.maxConcurrency,
    inputPriceMicrosPerMtok: BigInt(input.inputPriceMicrosPerMtok),
    outputPriceMicrosPerMtok: BigInt(input.outputPriceMicrosPerMtok),
    maxCostPerCallMicros: BigInt(input.maxCostPerCallMicros),
    monthlyBudgetMicros:
      input.monthlyBudgetMicros === null ? null : BigInt(input.monthlyBudgetMicros),
    malformedRetries: input.malformedRetries,
    settings: input.settings,
  };
}

// drizzle wraps the driver's error, so the Postgres code may be on the cause
function hasPgCode(error: unknown, code: string): boolean {
  const direct = (error as { code?: unknown } | null)?.code;
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return direct === code || cause === code;
}

// The message of the innermost cause: for a refused connection, "connect ECONNREFUSED 127.0.0.1:1"
function rootMessage(error: unknown): string {
  let current = error;
  while (current instanceof Error && current.cause instanceof Error) {
    current = current.cause;
  }
  // several addresses were tried: their errors say what happened, and the one around them says nothing
  if (current instanceof AggregateError && current.errors.length > 0) {
    return current.errors.map(rootMessage).join('; ');
  }
  return current instanceof Error ? current.message : String(current);
}

function hasErrorName(error: unknown, name: string): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current.name === name) {
      return true;
    }
  }
  return false;
}

// Turns whatever a failed connection test threw into the reason and message Settings shows. A provider
// failure is a result here, never a server error.
export function describeTestFailure(
  error: unknown,
  label: string,
  baseUrl: string | null,
): Extract<TestConnectionResult, { ok: false }> {
  const failed = (
    reason: Extract<TestConnectionResult, { ok: false }>['reason'],
    message: string,
  ) => ({ ok: false, reason, message }) as const;
  if (error instanceof AwaitingUserError) {
    return failed('other', describeAwaitingReason(error.reason, label));
  }
  if (error instanceof MissingApiKeyError) {
    return failed('auth', error.message);
  }
  if (error instanceof MalformedOutputError) {
    return failed('malformed', error.message);
  }
  // the original error may sit behind a PermanentTaskError
  const original =
    error instanceof PermanentTaskError && error.cause !== undefined ? error.cause : error;
  if (
    APICallError.isInstance(original) &&
    (original.statusCode === 401 || original.statusCode === 403)
  ) {
    return failed('auth', `The provider rejected the API key (HTTP ${original.statusCode})`);
  }
  if (hasErrorName(error, 'TimeoutError')) {
    return failed('timeout', `The model did not answer in time (${label})`);
  }
  if (
    isNetworkError(original) ||
    (APICallError.isInstance(original) && original.statusCode === undefined)
  ) {
    return failed(
      'unreachable',
      `Could not reach the model server${baseUrl === null ? '' : ` at ${baseUrl}`} (${rootMessage(original)})`,
    );
  }
  return failed('other', error instanceof Error ? error.message : String(error));
}

@Injectable()
export class SettingsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DB) private readonly db: Db,
    private readonly llm: LlmService,
  ) {}

  // ---- providers

  async listProviders(): Promise<ProviderResponse[]> {
    const rows = await this.db.select().from(modelProvider).orderBy(modelProvider.name);
    return rows.map((row) => this.toProviderResponse(row));
  }

  async createProvider(input: CreateProviderRequest): Promise<ProviderResponse> {
    try {
      await assertLocality(input);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
    try {
      const [row] = await this.db
        .insert(modelProvider)
        .values({
          name: input.name,
          kind: input.kind,
          baseUrl: input.baseUrl,
          apiKeyEnv: input.apiKeyEnv,
          locality: input.locality,
        })
        .returning();
      return this.toProviderResponse(row!);
    } catch (error) {
      if (hasPgCode(error, '23505')) {
        throw new ConflictException(`A provider named "${input.name}" already exists`);
      }
      throw error;
    }
  }

  private toProviderResponse(row: typeof modelProvider.$inferSelect): ProviderResponse {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      baseUrl: row.baseUrl,
      apiKeyEnv: row.apiKeyEnv,
      locality: row.locality,
      apiKeyPresent: this.keyPresent(row.apiKeyEnv),
    };
  }

  private keyPresent(name: string | null): boolean {
    if (name === null) {
      return false;
    }
    try {
      return readProviderKey(name, this.env) !== undefined;
    } catch {
      return false;
    }
  }

  // ---- models

  async listModels(): Promise<ModelResponse[]> {
    const rows = await this.modelRows();
    return rows.map(toModelResponse);
  }

  async createModel(input: CreateModelRequest): Promise<ModelResponse> {
    const [provider] = await this.db
      .select({ id: modelProvider.id })
      .from(modelProvider)
      .where(eq(modelProvider.id, input.providerId));
    if (provider === undefined) {
      throw new BadRequestException(`Unknown provider ${input.providerId}`);
    }
    try {
      const id = await this.db.transaction(async (tx) => {
        const [config] = await tx
          .insert(modelConfig)
          .values({ providerId: input.providerId, label: input.label })
          .returning({ id: modelConfig.id });
        const [rev] = await tx
          .insert(modelConfigRevision)
          .values(revisionValues(config!.id, input.revision))
          .returning({ id: modelConfigRevision.id });
        await tx
          .update(modelConfig)
          .set({ currentRevisionId: rev!.id })
          .where(eq(modelConfig.id, config!.id));
        return config!.id;
      });
      return await this.getModel(id);
    } catch (error) {
      if (hasPgCode(error, '23505')) {
        throw new ConflictException(`A model labelled "${input.label}" already exists`);
      }
      throw error;
    }
  }

  // A revision is never edited: this adds a new one and makes it current
  async addRevision(id: string, input: RevisionInput): Promise<ModelResponse> {
    await this.db.transaction(async (tx) => {
      const [config] = await tx
        .select({ id: modelConfig.id })
        .from(modelConfig)
        .where(eq(modelConfig.id, id))
        .for('update');
      if (config === undefined) {
        throw new NotFoundException(`No model ${id}`);
      }
      const [rev] = await tx
        .insert(modelConfigRevision)
        .values(revisionValues(id, input))
        .returning({ id: modelConfigRevision.id });
      await tx
        .update(modelConfig)
        .set({ currentRevisionId: rev!.id })
        .where(eq(modelConfig.id, id));
    });
    return this.getModel(id);
  }

  async retireModel(id: string): Promise<ModelResponse> {
    const updated = await this.db
      .update(modelConfig)
      .set({ status: 'retired' })
      .where(eq(modelConfig.id, id))
      .returning({ id: modelConfig.id });
    if (updated.length === 0) {
      throw new NotFoundException(`No model ${id}`);
    }
    return this.getModel(id);
  }

  private async getModel(id: string): Promise<ModelResponse> {
    const [row] = await this.modelRows(id);
    if (row === undefined) {
      throw new NotFoundException(`No model ${id}`);
    }
    return toModelResponse(row);
  }

  private modelRows(id?: string) {
    return this.db
      .select({
        config: modelConfig,
        providerName: modelProvider.name,
        revision: modelConfigRevision,
      })
      .from(modelConfig)
      .innerJoin(modelProvider, eq(modelProvider.id, modelConfig.providerId))
      .leftJoin(modelConfigRevision, eq(modelConfigRevision.id, modelConfig.currentRevisionId))
      .where(id === undefined ? undefined : eq(modelConfig.id, id))
      .orderBy(modelConfig.label);
  }

  // ---- tasks

  async listTasks(): Promise<TaskModelResponse[]> {
    const rows = await this.db.select().from(taskModel);
    const byName = new Map(rows.map((row) => [row.taskName, row]));
    return TASKS.map((task) => toTaskResponse(task.name, byName.get(task.name)));
  }

  async getTask(taskName: string): Promise<TaskModelResponse> {
    this.assertKnownTask(taskName);
    const [row] = await this.db.select().from(taskModel).where(eq(taskModel.taskName, taskName));
    return toTaskResponse(taskName, row);
  }

  async setTask(taskName: string, input: SetTaskModelRequest): Promise<TaskModelResponse> {
    this.assertKnownTask(taskName);
    const ids = [input.modelConfigId, ...input.fallbackModelConfigIds];
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('A model can appear only once in a task chain');
    }
    const found = await this.db
      .select({ id: modelConfig.id, label: modelConfig.label, status: modelConfig.status })
      .from(modelConfig)
      .where(inArray(modelConfig.id, ids));
    const unknown = ids.find((id) => !found.some((row) => row.id === id));
    if (unknown !== undefined) {
      throw new BadRequestException(`Unknown model ${unknown}`);
    }
    const retired = found.find((row) => row.status !== 'active');
    if (retired !== undefined) {
      throw new BadRequestException(`The model "${retired.label}" is retired`);
    }
    await this.db
      .insert(taskModel)
      .values({
        taskName,
        modelConfigId: input.modelConfigId,
        fallbackModelConfigIds: input.fallbackModelConfigIds,
      })
      .onConflictDoUpdate({
        target: taskModel.taskName,
        set: {
          modelConfigId: input.modelConfigId,
          fallbackModelConfigIds: input.fallbackModelConfigIds,
        },
      });
    return this.getTask(taskName);
  }

  private assertKnownTask(taskName: string): void {
    if (!TASKS.some((task) => task.name === taskName)) {
      throw new NotFoundException(`No task "${taskName}"`);
    }
  }

  // ---- connection test

  // Runs the connection_test task on exactly this model, skipping the cache. A provider failure is
  // a result, never an error: Settings shows its reason.
  async testConnection(id: string): Promise<TestConnectionResult> {
    const model = await this.getModel(id);
    const [provider] = await this.db
      .select({ baseUrl: modelProvider.baseUrl })
      .from(modelProvider)
      .where(eq(modelProvider.id, model.providerId));
    try {
      const { aiCallIds } = await this.llm.run(
        connectionTestTask,
        { echo: 'ping' },
        { bypassCache: true, modelConfigId: id, maxWaitMs: TEST_MAX_WAIT_MS },
      );
      // the time of the call that answered, without the wait for its turn
      const [call] = await this.db
        .select({ latencyMs: aiCall.latencyMs })
        .from(aiCall)
        .where(eq(aiCall.id, aiCallIds.at(-1)!));
      return { ok: true, latencyMs: call?.latencyMs ?? 0 };
    } catch (error) {
      return describeTestFailure(error, model.label, provider?.baseUrl ?? null);
    }
  }

  // ---- budgets and backups

  // The current UTC month per model: the limit, what is spent and reserved, and the calls whose billing
  // is unknown. A model with a budget but no row yet shows its limit and zero spending;
  // one without a budget is listed only if there is something to show.
  async budgets(now: Date = new Date()): Promise<BudgetResponse[]> {
    const period = currentPeriod(now);
    const monthStart = new Date(`${period}-01T00:00:00Z`);
    const models = await this.modelRows();
    const rows = await this.db.select().from(modelBudget).where(eq(modelBudget.period, period));
    const budgetByModel = new Map(rows.map((row) => [row.modelConfigId, row]));
    const unknownCalls = await this.db
      .select({
        modelConfigId: modelConfigRevision.modelConfigId,
        calls: sql<number>`count(*)::int`,
      })
      .from(aiCall)
      .innerJoin(modelConfigRevision, eq(modelConfigRevision.id, aiCall.modelConfigRevisionId))
      .where(and(eq(aiCall.outcome, 'possibly_billed'), gte(aiCall.startedAt, monthStart)))
      .groupBy(modelConfigRevision.modelConfigId);
    const callsByModel = new Map(unknownCalls.map((row) => [row.modelConfigId, row.calls]));

    return models.flatMap(({ config, revision }) => {
      const budget = budgetByModel.get(config.id);
      // the current revision's budget wins: removing it leaves a stale row that no longer limits anything
      const limit = revision ? revision.monthlyBudgetMicros : (budget?.limitMicros ?? null);
      const calls = callsByModel.get(config.id) ?? 0;
      const spent = budget?.spentMicros ?? 0n;
      const reserved = budget?.reservedMicros ?? 0n;
      if (limit === null && calls === 0 && spent === 0n && reserved === 0n) {
        return [];
      }
      return [
        {
          modelConfigId: config.id,
          label: config.label,
          period,
          limitMicros: limit === null ? null : Number(limit),
          spentMicros: Number(spent),
          reservedMicros: Number(reserved),
          possiblyBilledCalls: calls,
        },
      ];
    });
  }

  // The last run of each kind: when it finished, how, and at which stage it failed
  async backupStatus(): Promise<BackupStatusResponse> {
    const last = async (kind: 'backup' | 'verify' | 'drill') => {
      const [row] = await this.db
        .select()
        .from(backupRun)
        .where(eq(backupRun.kind, kind))
        .orderBy(desc(backupRun.finishedAt))
        .limit(1);
      return row === undefined
        ? null
        : { at: row.finishedAt.toISOString(), status: row.status, stage: row.stage };
    };
    return {
      backup: await last('backup'),
      verify: await last('verify'),
      drill: await last('drill'),
    };
  }
}

function toModelResponse(row: {
  config: typeof modelConfig.$inferSelect;
  providerName: string;
  revision: RevisionRow | null;
}): ModelResponse {
  return {
    id: row.config.id,
    providerId: row.config.providerId,
    providerName: row.providerName,
    label: row.config.label,
    status: row.config.status,
    currentRevision: row.revision === null ? null : toRevisionResponse(row.revision),
  };
}

function toTaskResponse(
  taskName: string,
  row: typeof taskModel.$inferSelect | undefined,
): TaskModelResponse {
  return {
    taskName,
    modelConfigId: row?.modelConfigId ?? null,
    fallbackModelConfigIds: row?.fallbackModelConfigIds ?? [],
  };
}
