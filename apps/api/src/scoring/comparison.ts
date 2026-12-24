import { graduationOf, type ItemAssessment, type Requirement } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import type { AssessedFit, FitInput } from '../llm/tasks/fit-assessment.js';
import { monthNow, monthOf } from './experience.js';

// What a model is given to compare, and what its answer stands for

// A single date of an education reads like the start of it, so the model is told what it is
function said(payload: ApprovedFact['payload'], today: number): object {
  const date = payload.kind === 'education' ? graduationOf(payload.period) : null;
  if (payload.kind !== 'education' || date === null) {
    return payload;
  }
  // JSON leaves out what is undefined
  return {
    ...payload,
    period: undefined,
    [monthOf(date, 1) > today ? 'expected' : 'graduated']: date,
  };
}

// Short names, because a model copies them better than ids
export function fitInput(
  items: readonly Requirement[],
  facts: readonly ApprovedFact[],
  now: Date,
): FitInput {
  const containers = [...new Set(facts.map(({ containerId }) => containerId))];
  return {
    requirements: items.map(({ kind, term, sourceQuotes }, i) => ({
      ref: `R${i + 1}`,
      kind,
      term,
      sourceQuotes,
    })),
    facts: facts.map(({ containerId, payload }, i) => ({
      ref: `F${i + 1}`,
      group: containerId === null ? null : `G${containers.indexOf(containerId) + 1}`,
      payload: said(payload, monthNow(now)),
    })),
  };
}

// The model's answer by the ids of the requirements and the facts, each requirement once
export function assessedItems(
  output: AssessedFit,
  items: readonly Requirement[],
  facts: readonly ApprovedFact[],
): ItemAssessment[] {
  const at = <T>(list: readonly T[], letter: string, ref: string) =>
    ref.startsWith(letter) ? list[Number(ref.slice(1)) - 1] : undefined;
  const assessed = new Map<string, ItemAssessment>();
  for (const { requirement, status, evidence, reason } of output.items) {
    const item = at(items, 'R', requirement);
    if (item && !assessed.has(item.id)) {
      assessed.set(item.id, {
        itemId: item.id,
        status,
        evidence: evidence.flatMap((ref) => at(facts, 'F', ref)?.revisionId ?? []),
        reason,
        by: 'model',
      });
    }
  }
  return [...assessed.values()];
}
