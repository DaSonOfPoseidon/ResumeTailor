import * as z from 'zod';
import {
  AwaitingUserReason,
  GenerationSettings,
  Locality,
  ProviderKind,
  StructuredOutputMode,
} from './llm.js';

// The key variables the app's own environment declares (EnvSchema)
export const KNOWN_KEY_VARS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'OPENROUTER_API_KEY',
] as const;

// Any other key variable must start with this, so a provider can never name a variable that holds
// something else (DATABASE_URL, a password, ...)
export const CUSTOM_KEY_PREFIX = 'RT_PROVIDER_KEY_';
const CUSTOM_KEY_PATTERN = /^RT_PROVIDER_KEY_[A-Z0-9_]+$/;

export function isAllowedKeyVar(name: string): boolean {
  return (KNOWN_KEY_VARS as readonly string[]).includes(name) || CUSTOM_KEY_PATTERN.test(name);
}

// The name of an environment variable, never its value
export const ApiKeyEnvName = z.string().refine(isAllowedKeyVar, {
  message: `must be one of ${KNOWN_KEY_VARS.join(', ')} or match ${CUSTOM_KEY_PATTERN}`,
});

// Postgres can't store NUL or an unpaired surrogate, and no name needs another control character
const isPlainText = (value: string) => !/[\p{Cc}\p{Cs}]/u.test(value);
const plainText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(isPlainText, { message: 'must not contain control characters' });

// Only a scheme, host and path. Credentials or a query could carry a key, which would then be stored and
// returned; and the path of each call is added at the end.
const isBareUrl = (value: string) => {
  if (!URL.canParse(value)) {
    return true; // z.url reports it
  }
  const { username, password } = new URL(value);
  // by the characters: URL.search and URL.hash are empty for a bare `?` or `#` too
  return username === '' && password === '' && !/[?#]/.test(value) && isPlainText(value);
};

const optionalUrl = z
  .url({ protocol: /^https?$/ })
  .refine(isBareUrl, {
    message: 'must hold no credentials, query or fragment: name a key variable instead',
  })
  .nullish()
  .transform((value) => value ?? null);

// Strict, so a request that carries an `apiKey` value is refused rather than silently ignored
export const CreateProviderRequest = z
  .strictObject({
    name: plainText(100),
    kind: ProviderKind,
    baseUrl: optionalUrl,
    apiKeyEnv: ApiKeyEnvName.nullish().transform((value) => value ?? null),
    locality: Locality,
  })
  .refine((provider) => provider.kind !== 'openai_compatible' || provider.baseUrl !== null, {
    path: ['baseUrl'],
    message: 'an OpenAI-compatible provider needs a base URL',
  });
export type CreateProviderRequest = z.infer<typeof CreateProviderRequest>;

export const ProviderResponse = z.object({
  id: z.string(),
  name: z.string(),
  kind: ProviderKind,
  baseUrl: z.string().nullable(),
  apiKeyEnv: z.string().nullable(),
  locality: Locality,
  // whether the named variable is set; its value is never returned
  apiKeyPresent: z.boolean(),
});
export type ProviderResponse = z.infer<typeof ProviderResponse>;

// Money is integer USD micros (1 USD = 1_000_000), as plain JSON numbers
const micros = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
// what an integer column holds
const count = z
  .number()
  .int()
  .min(1)
  .max(2 ** 31 - 1);
// Postgres returns ids in lower case, and they are compared with those
const id = z.uuid().toLowerCase();

// Together these bound how long one task can take. The job that runs it must not expire before (QUEUE_OPTIONS
// in apps/api/src/jobs/boss.ts).
export const MAX_MODEL_TIMEOUT_MS = 30 * 60_000;
export const MAX_MALFORMED_RETRIES = 5;
export const MAX_FALLBACK_MODELS = 3;

export const RevisionInput = z
  .strictObject({
    modelId: plainText(200),
    structuredOutputMode: StructuredOutputMode,
    supportsSystemPrompt: z.boolean(),
    contextTokens: count,
    maxOutputTokens: count,
    timeoutMs: z.number().int().min(1000).max(MAX_MODEL_TIMEOUT_MS),
    maxConcurrency: count,
    inputPriceMicrosPerMtok: micros,
    outputPriceMicrosPerMtok: micros,
    maxCostPerCallMicros: micros,
    monthlyBudgetMicros: micros.nullable(),
    malformedRetries: z.number().int().min(0).max(MAX_MALFORMED_RETRIES),
    settings: GenerationSettings,
  })
  .refine((rev) => rev.maxOutputTokens < rev.contextTokens, {
    path: ['maxOutputTokens'],
    message: 'must be smaller than the context size',
  });
export type RevisionInput = z.infer<typeof RevisionInput>;

export const CreateModelRequest = z.strictObject({
  providerId: id,
  label: plainText(100),
  revision: RevisionInput,
});
export type CreateModelRequest = z.infer<typeof CreateModelRequest>;

// A revision as the API returns it: the input plus its id
export const RevisionResponse = z.object({
  id: z.string(),
  createdAt: z.string(),
  modelId: z.string(),
  structuredOutputMode: StructuredOutputMode,
  supportsSystemPrompt: z.boolean(),
  contextTokens: z.number(),
  maxOutputTokens: z.number(),
  timeoutMs: z.number(),
  maxConcurrency: z.number(),
  inputPriceMicrosPerMtok: z.number(),
  outputPriceMicrosPerMtok: z.number(),
  maxCostPerCallMicros: z.number(),
  monthlyBudgetMicros: z.number().nullable(),
  malformedRetries: z.number(),
  settings: GenerationSettings,
});
export type RevisionResponse = z.infer<typeof RevisionResponse>;

export const ModelResponse = z.object({
  id: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  label: z.string(),
  status: z.enum(['active', 'retired']),
  currentRevision: RevisionResponse.nullable(),
});
export type ModelResponse = z.infer<typeof ModelResponse>;

export const SetTaskModelRequest = z.strictObject({
  modelConfigId: id,
  fallbackModelConfigIds: z.array(id).max(MAX_FALLBACK_MODELS).default([]),
});
export type SetTaskModelRequest = z.infer<typeof SetTaskModelRequest>;

export const TaskModelResponse = z.object({
  taskName: z.string(),
  // null until the task is assigned
  modelConfigId: z.string().nullable(),
  fallbackModelConfigIds: z.array(z.string()),
});
export type TaskModelResponse = z.infer<typeof TaskModelResponse>;

export const TestConnectionResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), latencyMs: z.number() }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['unreachable', 'auth', 'malformed', 'timeout', 'other']),
    message: z.string(),
  }),
]);
export type TestConnectionResult = z.infer<typeof TestConnectionResult>;

export const BudgetResponse = z.object({
  modelConfigId: z.string(),
  label: z.string(),
  period: z.string(),
  // null when the model has no monthly budget
  limitMicros: z.number().nullable(),
  spentMicros: z.number(),
  reservedMicros: z.number(),
  possiblyBilledCalls: z.number(),
});
export type BudgetResponse = z.infer<typeof BudgetResponse>;

const BackupStatusEntry = z
  .object({
    at: z.string(),
    status: z.enum(['succeeded', 'failed']),
    stage: z.string().nullable(),
  })
  .nullable();

export const BackupStatusResponse = z.object({
  backup: BackupStatusEntry,
  verify: BackupStatusEntry,
  drill: BackupStatusEntry,
});
export type BackupStatusResponse = z.infer<typeof BackupStatusResponse>;

const usd = (micros: number) => `${(micros / 1_000_000).toFixed(4)} USD`;

// What the user is told when a call needs them. `label` names the model the reason is about.
export function describeAwaitingReason(reason: AwaitingUserReason, label: string): string {
  switch (reason.kind) {
    case 'budget_missing':
      return `Set a monthly budget for ${label} (or set its prices to 0)`;
    case 'budget_exceeded':
      return `The monthly budget for ${label} is used up: this call may cost ${usd(reason.estimateMicros)} and ${usd(reason.remainingMicros)} is left`;
    case 'call_cost_limit':
      return `One call to ${label} may cost ${usd(reason.estimateMicros)}, over its limit of ${usd(reason.limitMicros)} per call`;
    case 'context_too_large':
      return `The prompt (about ${reason.estimatedTokens} tokens) does not fit ${label} (${reason.availableTokens} tokens available)`;
    case 'external_fallback_approval':
      return `The task would move from a local model to an external one: approve it to continue`;
    case 'permanent_error':
      return reason.message;
  }
}
