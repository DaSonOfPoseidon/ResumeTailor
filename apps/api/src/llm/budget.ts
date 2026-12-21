import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { modelBudget } from '../db/schema/models.js';
import { AwaitingUserError } from './errors.js';
import type { ModelConfigRevisionRow } from './providers.js';

// A database or a transaction: settle and release run inside the same transaction as the ai_call update
export type BudgetDb = Pick<Db, 'select' | 'insert' | 'update'>;

const MICROS_PER_USD = 1_000_000n;

// Deliberately high: one token per three ASCII characters over-counts English text, and every
// non-ASCII code point counts as a whole token (CJK text runs at about one token per character)
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if (char.charCodeAt(0) < 128) {
      ascii += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(ascii / 3) + other;
}

// Prices are USD micros per million tokens, so the cost in micros is tokens * price / 1e6, rounded up
// on each side
export function costMicros(
  rev: Pick<ModelConfigRevisionRow, 'inputPriceMicrosPerMtok' | 'outputPriceMicrosPerMtok'>,
  inputTokens: number,
  outputTokens: number,
): bigint {
  const ceilDiv = (numerator: bigint) => (numerator + MICROS_PER_USD - 1n) / MICROS_PER_USD;
  return (
    ceilDiv(BigInt(inputTokens) * rev.inputPriceMicrosPerMtok) +
    ceilDiv(BigInt(outputTokens) * rev.outputPriceMicrosPerMtok)
  );
}

// The worst case for one call: the estimated input plus the most the model may write
export function estimateCostMicros(
  rev: Pick<
    ModelConfigRevisionRow,
    'inputPriceMicrosPerMtok' | 'outputPriceMicrosPerMtok' | 'maxOutputTokens'
  >,
  inputTokens: number,
): bigint {
  return costMicros(rev, inputTokens, rev.maxOutputTokens);
}

// The budget period of a moment: its month in UTC, YYYY-MM
export function currentPeriod(now: Date): string {
  return now.toISOString().slice(0, 7);
}

// Reserves `estimate` against the model's budget for the month of `now`, in one conditional UPDATE, so
// calls running in parallel cannot overspend. Returns null when it would pass the limit. `limitMicros`
// comes from the revision in use, so a changed budget applies from the next call on; the row only
// records the limit of its last reservation.
export async function reserve(
  db: BudgetDb,
  modelConfigId: string,
  limitMicros: bigint,
  estimate: bigint,
  now: Date,
): Promise<{ budgetId: string } | null> {
  const period = currentPeriod(now);
  await db
    .insert(modelBudget)
    .values({ modelConfigId, period, limitMicros })
    .onConflictDoNothing({ target: [modelBudget.modelConfigId, modelBudget.period] });
  const [row] = await db
    .update(modelBudget)
    .set({ limitMicros, reservedMicros: sql`${modelBudget.reservedMicros} + ${estimate}` })
    .where(
      and(
        eq(modelBudget.modelConfigId, modelConfigId),
        eq(modelBudget.period, period),
        sql`${modelBudget.spentMicros} + ${modelBudget.reservedMicros} + ${estimate} <= ${limitMicros}`,
      ),
    )
    .returning({ id: modelBudget.id });
  return row === undefined ? null : { budgetId: row.id };
}

// Turns a reservation into spending. It names the budget row it reserved on, so a call reserved in
// December and settled in January still settles December.
export async function settle(
  db: BudgetDb,
  budgetId: string,
  reserved: bigint,
  actual: bigint,
): Promise<void> {
  await db
    .update(modelBudget)
    .set({
      reservedMicros: sql`${modelBudget.reservedMicros} - ${reserved}`,
      spentMicros: sql`${modelBudget.spentMicros} + ${actual}`,
    })
    .where(eq(modelBudget.id, budgetId));
}

// Gives a reservation back without spending it
export async function release(db: BudgetDb, budgetId: string, reserved: bigint): Promise<void> {
  await settle(db, budgetId, reserved, 0n);
}

export type Preflight = {
  estimate: bigint;
  inputTokens: number;
  // the budget row holding the reservation; null when the model has no monthly budget
  budgetId: string | null;
};

// The checks before a call. Throws AwaitingUserError when the prompt does not fit the model, one call
// would cost too much, the model has a price but no monthly budget, or the budget cannot cover it. On
// success the estimate is reserved (unless the model is free): the caller must settle or release it.
export async function preflight(
  db: BudgetDb,
  rev: ModelConfigRevisionRow,
  promptText: string,
  now: Date = new Date(),
): Promise<Preflight> {
  const inputTokens = estimateTokens(promptText);
  const availableTokens = rev.contextTokens - rev.maxOutputTokens;
  if (inputTokens > availableTokens) {
    throw new AwaitingUserError({
      kind: 'context_too_large',
      modelConfigId: rev.modelConfigId,
      estimatedTokens: inputTokens,
      availableTokens,
    });
  }

  const estimate = estimateCostMicros(rev, inputTokens);
  if (estimate > rev.maxCostPerCallMicros) {
    throw new AwaitingUserError({
      kind: 'call_cost_limit',
      modelConfigId: rev.modelConfigId,
      estimateMicros: Number(estimate),
      limitMicros: Number(rev.maxCostPerCallMicros),
    });
  }

  // a free call has nothing to limit, even when the month went over the budget before the model was free
  if (estimate === 0n) {
    return { estimate, inputTokens, budgetId: null };
  }
  if (rev.monthlyBudgetMicros === null) {
    // a priced model without a budget must not run
    throw new AwaitingUserError({ kind: 'budget_missing', modelConfigId: rev.modelConfigId });
  }
  const held = await reserve(db, rev.modelConfigId, rev.monthlyBudgetMicros, estimate, now);
  if (held === null) {
    const [row] = await db
      .select()
      .from(modelBudget)
      .where(
        and(
          eq(modelBudget.modelConfigId, rev.modelConfigId),
          eq(modelBudget.period, currentPeriod(now)),
        ),
      );
    const left = rev.monthlyBudgetMicros - (row?.spentMicros ?? 0n) - (row?.reservedMicros ?? 0n);
    throw new AwaitingUserError({
      kind: 'budget_exceeded',
      modelConfigId: rev.modelConfigId,
      estimateMicros: Number(estimate),
      remainingMicros: Number(left > 0n ? left : 0n),
    });
  }
  return { estimate, inputTokens, budgetId: held.budgetId };
}
