import type {
  AiCallError,
  AwaitingUserReason,
  ContactInfo,
  PreviewMessages,
} from '@resumetailor/shared';
import { Logger } from '@nestjs/common';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import {
  generateText,
  JSONParseError,
  NoObjectGeneratedError,
  Output,
  type LanguageModel,
  type ModelMessage,
} from 'ai';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import { isStorable, storableText } from '../db/storable.js';
import type { Db } from '../db/client.js';
import { aiCall } from '../db/schema/llm.js';
import { costMicros, preflight, settle } from './budget.js';
import { cacheKey, getCached, putCached } from './cache.js';
import { resolveChain, resolveSingle, type ChainEntry } from './chain.js';
import {
  AwaitingUserError,
  classifyError,
  isUnbilled,
  MalformedOutputError,
  ModelBusyError,
  PermanentTaskError,
} from './errors.js';
import { parsePromptedJson } from './output.js';
import {
  createLanguageModel,
  needsSchemaInPrompt,
  ollamaOptions,
  type ModelConfigRevisionRow,
  type ModelProviderRow,
} from './providers.js';
import { assertLocalityAtCall, type ResolveHost } from './locality.js';
import { Slots } from './slots.js';
import { createRedactor, restoreContacts, type ContactMap } from './redact.js';
import type { TaskDef } from './tasks.js';

export type RunTaskDeps = {
  db: Db;
  env: Env;
  // Builds the model for a provider and revision; tests replace it with a mock model
  createModel?: (
    provider: ModelProviderRow,
    rev: ModelConfigRevisionRow,
    env: Env,
  ) => LanguageModel;
  // How a local provider's host is resolved for the check before each call; tests replace it
  resolveHost?: ResolveHost;
};

export type RunTaskOptions = {
  // the job_step this call belongs to; its ai_call rows are marked if the worker dies
  stepId?: string;
  signal?: AbortSignal;
  // skip the cache lookup; the fresh result still overwrites the entry
  bypassCache?: boolean;
  // the external model revisions the user approved for this step, one click each; a local primary may
  // fall back to an external model only if its current revision is one of these
  approvedExternalRevisionIds?: readonly string[];
  // the applicant's contact details. Whatever they match, any email or phone number found in the text, and
  // any URL that looks like the applicant's (see redactContacts), is swapped for a placeholder before an
  // external model sees it, and put back in the output.
  redaction?: ContactInfo | null;
  // run on exactly this model config, with no fallbacks, instead of the task's assigned chain (Settings'
  // "Test connection")
  modelConfigId?: string;
  // how long to wait for a slot of a busy model before giving up with ModelBusyError; no limit by default
  maxWaitMs?: number;
};

export type RunTaskResult<O extends z.ZodTypeAny> = {
  output: z.infer<O>;
  cached: boolean;
  aiCallIds: string[];
};

type ModelTarget = Pick<ChainEntry, 'provider' | 'revision'>;

type Usage = { inputTokens: number | undefined; outputTokens: number | undefined };

// Model output is saved as JSON, so a string in it that the database would refuse makes it malformed
function assertStorable(value: unknown, path: (string | number)[] = []): void {
  if (typeof value === 'string') {
    if (!isStorable(value)) {
      throw new z.ZodError([
        {
          code: 'custom',
          path,
          message: 'the text holds a NUL character or an unpaired surrogate',
          input: value,
        },
      ]);
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => assertStorable(item, [...path, i]));
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      assertStorable(key, [...path, 'key']);
      assertStorable(item, [...path, key]);
    }
  }
}

// The failure's text for ai_call and for the model's next attempt. It may quote the model's reply, so what
// the database can't store is replaced.
function describeFailure(error: unknown): string {
  return storableText(failureMessage(error));
}

function failureMessage(error: unknown): string {
  if (error instanceof z.ZodError) {
    return z.prettifyError(error);
  }
  if (NoObjectGeneratedError.isInstance(error) && error.cause !== undefined) {
    return failureMessage(error.cause);
  }
  if (JSONParseError.isInstance(error)) {
    return `the reply was not valid JSON (${error.cause instanceof Error ? error.cause.message : error.message})`;
  }
  return error instanceof Error ? error.message : String(error);
}

// What is known of a reply even when it turns out to be unusable: its text, to show the model what it
// said, and the tokens it cost
type Reply = { text?: string; usage?: Usage };

// The SDK validates native output before it returns, and its error then holds the reply; anything that
// fails later leaves it in `reply`
function failedReply(error: unknown, reply: Reply): { text: string | undefined; usage: Usage } {
  const { text, usage } = NoObjectGeneratedError.isInstance(error) ? error : reply;
  return {
    text,
    usage: { inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens },
  };
}

function schemaText(schema: z.ZodTypeAny): string {
  return JSON.stringify(z.toJSONSchema(schema));
}

// Everything sent to the model, for the size and cost estimates. `schema` is the output schema when the
// request carries it beside the messages, where it costs input tokens too.
function promptText(system: string, messages: ModelMessage[], schema: string): string {
  return [
    system,
    schema,
    ...messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))),
  ].join('\n');
}

// Runs one model call and returns the validated output. Throws on any failure.
async function callModel<O extends z.ZodTypeAny>(
  model: LanguageModel,
  target: ModelTarget,
  task: TaskDef<never, O>,
  system: string,
  messages: ModelMessage[],
  signal: AbortSignal | undefined,
  // filled in as soon as the model answered, before the answer is validated
  reply: Reply,
): Promise<{ output: z.infer<O>; usage: Usage }> {
  // already cancelled: send nothing, whatever the model's client does with an aborted signal
  signal?.throwIfAborted();
  const { provider, revision } = target;
  const abortSignal = AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(revision.timeoutMs),
  ]);
  const common = {
    model,
    // pg-boss retries the job, so the SDK must not retry on its own
    maxRetries: 0,
    abortSignal,
    maxOutputTokens: revision.maxOutputTokens,
    ...revision.settings,
    // a model without system-prompt support gets it in the first user message
    ...(revision.supportsSystemPrompt ? { system } : {}),
    messages,
    ...(provider.kind === 'ollama' && { providerOptions: { ollama: ollamaOptions(revision) } }),
  };

  if (revision.structuredOutputMode === 'prompted') {
    const result = await generateText(common);
    reply.text = result.text;
    reply.usage = result.usage;
    const output = task.schema.parse(parsePromptedJson(result.text)) as z.infer<O>;
    assertStorable(output);
    return { output, usage: result.usage };
  }

  const result = await generateText({
    ...common,
    output: Output.object({ schema: task.schema }),
    // Anthropic can enforce a schema natively or through a forced "json" tool
    ...(provider.kind === 'anthropic' && revision.structuredOutputMode === 'tool_call'
      ? { providerOptions: { anthropic: { structuredOutputMode: 'jsonTool' } } }
      : {}),
  });
  reply.text = result.text;
  reply.usage = result.usage;
  // throws when the reply was empty
  const output = result.output as z.infer<O>;
  assertStorable(output);
  return { output, usage: result.usage };
}

const logger = new Logger('runTask');

// holds each model config to its `maxConcurrency`
const slots = new Slots();

// `contacts` maps the placeholders in the text back to the original values; it is empty for a local model
type Prepared = { system: string; prompt: string; contacts: ContactMap };

// What is sent to a model for the first attempt: the system text and the prompt, shaped by the
// revision's structured-output mode and system-prompt support. For an external model the contact
// details are swapped for placeholders here, so the text that is sent and the text shown for approval
// or in the preview are the same redacted text. A local model gets the text as it is. Characters that the
// database refuses are replaced first, because an approval is stored with the text it is for.
function prepare<I, O extends z.ZodTypeAny>(
  task: TaskDef<I, O>,
  input: I,
  target: ModelTarget,
  redaction: ContactInfo | null,
): Prepared {
  const { revision } = target;
  let prompt = task.buildPrompt(input);
  if (needsSchemaInPrompt(target.provider, revision)) {
    prompt += `\n\nReply with only a JSON object that matches this JSON Schema:\n${schemaText(task.schema)}`;
  }
  prompt = storableText(prompt);
  const text = revision.supportsSystemPrompt
    ? { system: task.system, prompt }
    : { system: '', prompt: `${task.system}\n\n${prompt}` };
  if (target.provider.locality !== 'external') {
    return { ...text, contacts: {} };
  }
  const redactor = createRedactor(redaction);
  return {
    system: redactor.redact(text.system),
    prompt: redactor.redact(text.prompt),
    contacts: redactor.map,
  };
}

// What runTask would send to the task's primary model, without sending it
export async function previewTask<I, O extends z.ZodTypeAny>(
  deps: Pick<RunTaskDeps, 'db'>,
  task: TaskDef<I, O>,
  input: I,
  opts: Pick<RunTaskOptions, 'redaction'> = {},
): Promise<{ modelConfigId: string; locality: 'local' | 'external'; messages: PreviewMessages }> {
  const [primary] = await resolveChain(deps.db, task.name);
  const { system, prompt } = prepare(task, input, primary!, opts.redaction ?? null);
  return {
    modelConfigId: primary!.config.id,
    locality: primary!.provider.locality,
    messages: { system, prompt },
  };
}

type AiCallHandle = { id: string; budgetId: string | null; reserved: bigint; startedAt: number };

// Closes an attempt and turns its reservation into spending in one transaction, so a crash never
// leaves a settled budget next to a call that still says "started". Unknown usage is charged at the
// reservation; `unbilled` (it never reached the provider, or was refused with an HTTP error) costs nothing
// and releases the reservation. The update only takes a call that is still "started": a call that was already closed
// (or marked possibly_billed by a recovery) changes nothing and settles nothing, so a reservation is
// never settled twice. Returns whether this call closed it.
export async function finishAiCall(
  db: Db,
  revision: Pick<ModelConfigRevisionRow, 'inputPriceMicrosPerMtok' | 'outputPriceMicrosPerMtok'>,
  call: AiCallHandle,
  result: {
    outcome: 'succeeded' | 'malformed' | 'failed';
    usage: Usage;
    error?: AiCallError | undefined;
    unbilled?: boolean | undefined;
  },
): Promise<boolean> {
  const { outcome, usage, error, unbilled = false } = result;
  const cost = unbilled
    ? 0n
    : usage.inputTokens === undefined || usage.outputTokens === undefined
      ? null
      : costMicros(revision, usage.inputTokens, usage.outputTokens);
  return db.transaction(async (tx) => {
    const closed = await tx
      .update(aiCall)
      .set({
        outcome,
        inputTokens: usage.inputTokens ?? null,
        outputTokens: usage.outputTokens ?? null,
        costMicros: cost,
        latencyMs: Date.now() - call.startedAt,
        error: error ?? null,
        finishedAt: sql`now()`,
      })
      .where(and(eq(aiCall.id, call.id), eq(aiCall.outcome, 'started')))
      .returning({ id: aiCall.id });
    if (closed.length === 0) {
      return false;
    }
    if (call.budgetId !== null) {
      await settle(tx, call.budgetId, call.reserved, cost ?? call.reserved);
    }
    return true;
  });
}

// What a retry can run into only because the bad reply is sent back with it
const RETRY_LIMITS = new Set<AwaitingUserReason['kind']>(['context_too_large', 'call_cost_limit']);

// The outcome of running one chain entry: the result, or a failure that the next entry may answer
type EntryOutcome<O extends z.ZodTypeAny> =
  { ok: true; result: RunTaskResult<O> } | { ok: false; error: unknown };

// Runs the attempts of one chain entry. Returns a failure (instead of throwing) when the entry is
// transiently down or kept returning malformed output, which is where the chain moves on. Anything
// else (a permanent error, a user decision, a database error) is thrown.
async function runEntry<I, O extends z.ZodTypeAny>(
  deps: RunTaskDeps,
  entry: ChainEntry,
  task: TaskDef<I, O>,
  input: I,
  prepared: Prepared,
  opts: RunTaskOptions,
  // every attempt's ai_call id across the chain; this entry appends its own
  aiCallIds: string[],
): Promise<EntryOutcome<O>> {
  const { db, env } = deps;
  const { provider, revision } = entry;
  // A local provider's host is checked again before anything is sent, reserved or logged
  try {
    await assertLocalityAtCall(provider, deps.resolveHost);
  } catch (error) {
    // a failed DNS lookup (it has an error code) may be a passing outage: the entry is down for now
    if (typeof (error as { code?: unknown }).code === 'string') {
      return { ok: false, error };
    }
    throw new PermanentTaskError(error instanceof Error ? error.message : String(error), error);
  }
  const baseRow = {
    jobStepId: opts.stepId ?? null,
    taskName: task.name,
    modelConfigRevisionId: revision.id,
  };
  const key = taskCacheKey(task, input, entry, opts.redaction);

  const model = (deps.createModel ?? createLanguageModel)(provider, revision, env);
  const { system } = prepared;
  const messages: ModelMessage[] = [{ role: 'user', content: prepared.prompt }];

  const sentSchema = needsSchemaInPrompt(provider, revision) ? '' : schemaText(task.schema);
  let lastFailure = '';
  let attempts = revision.malformedRetries + 1;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    // Throws AwaitingUserError when the prompt is too big, the call too dear or the budget spent. The
    // worst-case cost is reserved together with the row that says what it is for, so a crash never leaves a
    // reservation that no recovery can find.
    let call: AiCallHandle;
    try {
      call = await db.transaction(async (tx) => {
        const held = await preflight(tx, revision, promptText(system, messages, sentSchema));
        const reserved = held.budgetId === null ? 0n : held.estimate;
        const [started] = await tx
          .insert(aiCall)
          .values({
            ...baseRow,
            attempt,
            outcome: 'started',
            budgetId: held.budgetId,
            reservedMicros: reserved,
          })
          .returning({ id: aiCall.id });
        return { id: started!.id, budgetId: held.budgetId, reserved, startedAt: Date.now() };
      });
    } catch (error) {
      // The bad reply made the retry too long or too dear. The task itself fits this model, so there is
      // nothing for the user to decide: it is out of retries, and the chain moves on.
      if (
        attempt > 1 &&
        error instanceof AwaitingUserError &&
        RETRY_LIMITS.has(error.reason.kind)
      ) {
        attempts = attempt - 1;
        break;
      }
      throw error;
    }
    aiCallIds.push(call.id);
    const reply: Reply = {};
    // a cancel that came before this point stops the call before anything is sent
    const cancelledBefore = opts.signal?.aborted === true;

    const finish = (
      outcome: 'succeeded' | 'malformed' | 'failed',
      usage: Usage,
      error?: AiCallError,
      unbilled = false,
    ) => finishAiCall(db, revision, call, { outcome, usage, error, unbilled });

    let result: { output: z.infer<O>; usage: Usage };
    try {
      result = await callModel(model, entry, task, system, messages, opts.signal, reply);
    } catch (error) {
      const kind = classifyError(error, opts.signal);
      const message = describeFailure(error);
      const { text, usage } = failedReply(error, reply);
      if (kind === 'malformed') {
        await finish('malformed', usage, { message });
        lastFailure = message;
        if (text) {
          messages.push({ role: 'assistant', content: text });
        }
        messages.push({
          role: 'user',
          content: `Your previous reply was not valid: ${message}\nReply again with only the corrected JSON.`,
        });
        continue;
      }
      const statusCode = (error as { statusCode?: unknown }).statusCode;
      await finish(
        'failed',
        usage,
        { message, ...(typeof statusCode === 'number' && { statusCode }) },
        cancelledBefore || isUnbilled(error),
      );
      if (kind === 'permanent') {
        throw new PermanentTaskError(
          opts.signal?.aborted ? 'The call was cancelled' : message,
          error,
        );
      }
      return { ok: false, error };
    }

    // The model answered. Nothing below is a model failure: the call is closed first, and a database
    // error from here on propagates as it is (transient) instead of being logged as a failed call.
    await finish('succeeded', result.usage);
    // the model saw placeholders; the validated output gets the real values back
    const output = restoreContacts(result.output, prepared.contacts);
    await putCached(db, { key, taskName: task.name, modelConfigRevisionId: revision.id, output });
    return { ok: true, result: { output, cached: false, aiCallIds } };
  }
  return {
    ok: false,
    error: new MalformedOutputError(
      `The model for "${task.name}" returned invalid output ${attempts} times: ${lastFailure}`,
    ),
  };
}

// The restored output of an external call holds the applicant's contact details, so those details are
// part of its key: other details must not be served that output
function taskCacheKey<I, O extends z.ZodTypeAny>(
  task: TaskDef<I, O>,
  input: I,
  { provider, revision }: ModelTarget,
  redaction: ContactInfo | null | undefined,
): string {
  return cacheKey({
    task: task.name,
    promptVersion: task.promptVersion,
    schemaVersion: task.schemaVersion,
    input: provider.locality === 'external' && redaction ? { input, redaction } : input,
    modelConfigRevisionId: revision.id,
    settings: revision.settings,
  });
}

// The only entry point to a model. Resolves the task's chain (its primary model, then its fallbacks),
// answers from each model's cached result when it can, logs every attempt in ai_call, validates the output against the
// task's schema, and retries malformed output with the validation error fed back.
//
// The chain moves to the next model only when the current one is transiently down or keeps returning
// malformed output; a permanent error stops the run. Local to local and external to external moves are
// automatic and logged. A local primary never reaches an external model on its own: that move needs
// that model's current revision in `opts.approvedExternalRevisionIds`, otherwise it throws an
// AwaitingUserError that carries the prompt that would be sent, before anything is sent or reserved.
// When the last model fails, its error is rethrown for the job's retry.
export async function runTask<I, O extends z.ZodTypeAny>(
  deps: RunTaskDeps,
  task: TaskDef<I, O>,
  input: I,
  opts: RunTaskOptions = {},
): Promise<RunTaskResult<O>> {
  const { db } = deps;
  const chain =
    opts.modelConfigId === undefined
      ? await resolveChain(db, task.name)
      : await resolveSingle(db, opts.modelConfigId);
  const primary = chain[0]!;
  // refused before anything is sent, by the chain that the call would use
  if (task.localOnly && chain.some((entry) => entry.provider.locality !== 'local')) {
    throw new PermanentTaskError(
      `“${task.name}” runs only on a model on your network. In Settings, choose one for it on the Tasks page, with no outside fallback.`,
    );
  }

  const aiCallIds: string[] = [];
  let previous: ChainEntry | undefined;
  let failure: unknown;
  for (const entry of chain) {
    const prepared = prepare(task, input, entry, opts.redaction ?? null);
    if (previous !== undefined) {
      if (
        primary.provider.locality === 'local' &&
        entry.provider.locality === 'external' &&
        !opts.approvedExternalRevisionIds?.includes(entry.revision.id)
      ) {
        throw new AwaitingUserError({
          kind: 'external_fallback_approval',
          fromModelConfigId: previous.config.id,
          toModelConfigId: entry.config.id,
          toModelConfigRevisionId: entry.revision.id,
          preview: { system: prepared.system, prompt: prepared.prompt },
        });
      }
      logger.warn(
        `Task "${task.name}" falls back from model config ${previous.config.id} to ${entry.config.id}`,
      );
    }
    if (opts.bypassCache !== true) {
      const hit = task.schema.safeParse(
        await getCached(db, taskCacheKey(task, input, entry, opts.redaction)),
      );
      if (hit.success) {
        const [row] = await db
          .insert(aiCall)
          .values({
            jobStepId: opts.stepId ?? null,
            taskName: task.name,
            modelConfigRevisionId: entry.revision.id,
            attempt: 1,
            outcome: 'cached',
            finishedAt: new Date(),
          })
          .returning({ id: aiCall.id });
        aiCallIds.push(row!.id);
        return { output: hit.data, cached: true, aiCallIds };
      }
    }
    // Waiting comes before anything is checked, reserved or logged, so a queued call holds no budget
    let leave: () => void;
    try {
      const signals = [
        ...(opts.signal ? [opts.signal] : []),
        ...(opts.maxWaitMs === undefined ? [] : [AbortSignal.timeout(opts.maxWaitMs)]),
      ];
      leave = await slots.acquire(
        entry.config.id,
        entry.revision.maxConcurrency,
        AbortSignal.any(signals),
      );
    } catch (error) {
      if (opts.signal?.aborted !== true) {
        throw new ModelBusyError();
      }
      throw new PermanentTaskError('The call was cancelled', error);
    }
    let outcome: EntryOutcome<O>;
    try {
      outcome = await runEntry(deps, entry, task, input, prepared, opts, aiCallIds);
    } finally {
      leave();
    }
    if (outcome.ok) {
      return outcome.result;
    }
    failure = outcome.error;
    previous = entry;
  }
  throw failure;
}

// Closes the calls that `which` selects and that are still "started": they were sent, never finished, and
// may have been billed. Each reservation is settled at the reserved amount, on the budget row it was
// reserved on.
async function closeStarted(db: Pick<Db, 'transaction'>, which: SQL): Promise<void> {
  await db.transaction(async (tx) => {
    // only the rows this statement moves out of "started" are settled, so a second recovery of the same
    // calls cannot settle one twice
    const marked = await tx
      .update(aiCall)
      .set({ outcome: 'possibly_billed', finishedAt: sql`now()` })
      .where(and(which, eq(aiCall.outcome, 'started')))
      .returning({ budgetId: aiCall.budgetId, reservedMicros: aiCall.reservedMicros });
    for (const row of marked) {
      if (row.budgetId !== null) {
        await settle(tx, row.budgetId, row.reservedMicros, row.reservedMicros);
      }
    }
  });
}

// Whether a model call of a step went through, so that its answer is in the cache
export async function hasAnswer(db: Pick<Db, 'select'>, stepId: string): Promise<boolean> {
  const [call] = await db
    .select({ id: aiCall.id })
    .from(aiCall)
    .where(and(eq(aiCall.jobStepId, stepId), eq(aiCall.outcome, 'succeeded')))
    .limit(1);
  return call !== undefined;
}

// The workflow engine calls this when a step's worker is gone: it picks the step up again, gives up on it,
// or the user cancelled it
export async function markPossiblyBilled(
  db: Pick<Db, 'transaction'>,
  stepId: string,
): Promise<void> {
  await closeStarted(db, eq(aiCall.jobStepId, stepId));
}

// The same for calls that belong to no step (Settings' "Test connection"), which no worker picks up again.
// Only for startup, before the app takes requests: there is one app process, so every such call still open
// then was left by the one before it.
export async function markOrphanedCalls(db: Pick<Db, 'transaction'>): Promise<void> {
  await closeStarted(db, isNull(aiCall.jobStepId));
}
