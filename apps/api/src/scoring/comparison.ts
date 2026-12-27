import {
  type FactPayload,
  graduationOf,
  type ItemAssessment,
  type Requirement,
} from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import type { AssessedFit, FitInput } from '../llm/tasks/fit-assessment.js';
import { monthNow } from './experience.js';
import { isUnfinished } from './settle.js';

// What a model is given to compare, and what its answer stands for

type Education = Extract<FactPayload, { kind: 'education' }>;
// an education as a model is shown it, once a date says how far it is
export type ShownEducation = Omit<Education, 'period'> &
  ({ degree: 'completed' | 'not finished yet' } | { study: 'ended' | 'not finished yet' }) & {
    ended?: string;
    expected?: string;
  };

// What a model is shown of a fact, in every prompt that asks it what a degree shows. A model doesn't know
// today's date, so it isn't left to judge the period of an education: it is told whether a degree is finished,
// and only for one that isn't, when that is expected. A study that names no degree is not called one, and keeps
// the date it ended. A year alone that is this year may be over or not, so then code says neither, and gives the
// date as the end.
export function shownToModel(payload: FactPayload, today: number): FactPayload | ShownEducation {
  if (payload.kind !== 'education') {
    return payload;
  }
  // of two dates, the end
  const end = graduationOf(payload.period) ?? payload.period.end;
  if (end === null) {
    return payload;
  }
  if (end === String(Math.floor(today / 12))) {
    const start = graduationOf(payload.period) ? null : payload.period.start;
    return { ...payload, period: { start, end } };
  }
  const school: Omit<Education, 'period'> & Partial<Pick<Education, 'period'>> = { ...payload };
  delete school.period;
  const date = end === 'present' ? undefined : end;
  if (isUnfinished(payload, today)) {
    const how = 'not finished yet';
    return {
      ...school,
      ...(payload.credential === null ? { study: how } : { degree: how }),
      ...(date && { expected: date }),
    };
  }
  return payload.credential === null
    ? { ...school, study: 'ended', ...(date && { ended: date }) }
    : { ...school, degree: 'completed' };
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
      payload: shownToModel(payload, monthNow(now)),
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
