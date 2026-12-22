import { eq } from 'drizzle-orm';
import type { Db } from '../../src/db/client.js';
import {
  modelConfig,
  modelConfigRevision,
  modelProvider,
  taskModel,
} from '../../src/db/schema/models.js';
import type { ModelConfigRevisionRow, ModelProviderRow } from '../../src/llm/providers.js';

type RevisionOverrides = Partial<typeof modelConfigRevision.$inferInsert>;
type ProviderOverrides = Partial<typeof modelProvider.$inferInsert>;

let counter = 0;

// Inserts a provider, a model config with one revision, and points `taskName` at it. Prices are USD
// micros per million tokens: 3 USD input, 15 USD output, and a 1000 USD monthly budget, unless overridden.
export async function seedModel(
  db: Db,
  taskName: string,
  overrides: { provider?: ProviderOverrides; revision?: RevisionOverrides } = {},
): Promise<{ provider: ModelProviderRow; revision: ModelConfigRevisionRow; configId: string }> {
  counter += 1;
  const [provider] = await db
    .insert(modelProvider)
    .values({
      name: `provider-${counter}`,
      kind: 'openai_compatible',
      baseUrl: 'http://localhost:11434/v1',
      locality: 'local',
      ...overrides.provider,
    })
    .returning();
  const [config] = await db
    .insert(modelConfig)
    .values({ providerId: provider!.id, label: `config-${counter}` })
    .returning();
  const [revision] = await db
    .insert(modelConfigRevision)
    .values({
      modelConfigId: config!.id,
      modelId: 'test-model',
      structuredOutputMode: 'native_schema',
      supportsSystemPrompt: true,
      contextTokens: 100_000,
      maxOutputTokens: 4_000,
      timeoutMs: 30_000,
      maxConcurrency: 1,
      inputPriceMicrosPerMtok: 3_000_000n,
      outputPriceMicrosPerMtok: 15_000_000n,
      maxCostPerCallMicros: 1_000_000n,
      // 1000 USD a month: priced models need a budget to run
      monthlyBudgetMicros: 1_000_000_000n,
      malformedRetries: 2,
      settings: {},
      ...overrides.revision,
    })
    .returning();
  await db
    .update(modelConfig)
    .set({ currentRevisionId: revision!.id })
    .where(eq(modelConfig.id, config!.id));
  await db
    .insert(taskModel)
    .values({ taskName, modelConfigId: config!.id })
    .onConflictDoUpdate({ target: taskModel.taskName, set: { modelConfigId: config!.id } });
  return { provider: provider!, revision: revision!, configId: config!.id };
}

// A successful mock-model reply with the given text and token counts
export function textReply(
  text: string,
  tokens: { input: number; output: number } = { input: 1000, output: 200 },
) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: undefined },
    usage: {
      inputTokens: {
        total: tokens.input,
        noCache: tokens.input,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: tokens.output, text: tokens.output, reasoning: undefined },
    },
    warnings: [],
  };
}
