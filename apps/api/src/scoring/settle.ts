import type { FactKind, ItemAssessment, PostingAnalysis, Requirement } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { backingSkill, monthNow, monthOf, monthsBackedBy } from './experience.js';
import type { SkillEntry } from './terms.js';

// What the user answered about a requirement
export type Answer = {
  itemId: string;
  answer: 'met' | 'partial' | 'not_met';
  factId: string | null;
};

// The kind of fact that can show a permit, a degree or a certificate. Anything may show the rest.
const SHOWN_BY: Partial<Record<Requirement['kind'], FactKind>> = {
  eligibility: 'eligibility',
  degree: 'education',
  certification: 'certification',
};
export const canShow = (requirement: Requirement['kind'], fact: FactKind) =>
  (SHOWN_BY[requirement] ?? fact) === fact;

// A certification shows nothing before it is issued, nor once it may have expired: of a year alone, only
// January is sure.
function isValid(payload: ApprovedFact['payload'], today: number): boolean {
  if (payload.kind !== 'certification') {
    return true;
  }
  const { issued, expires } = payload;
  return (
    (issued === null || monthOf(issued, 1) <= today) &&
    (expires === null || monthOf(expires, 1) >= today)
  );
}

// Still being earned. A year alone may be over, so only a later one says that.
function isUnfinished(payload: ApprovedFact['payload'], today: number): boolean {
  if (payload.kind !== 'education') {
    return false;
  }
  const { end } = payload.period;
  return end === 'present' || (end !== null && monthOf(end, 1) > today);
}

function yearsText(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const part = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`;
  return years === 0 || rest === 0
    ? part(years || rest, years === 0 ? 'month' : 'year')
    : `${part(years, 'year')} and ${part(rest, 'month')}`;
}

// Turns what the model said into what counts. Nothing is met without an approved fact, only the user can
// confirm that something is not met, and years are counted and not judged.
export function settleItems(
  analysis: PostingAnalysis,
  fromModel: readonly ItemAssessment[],
  answers: readonly Answer[],
  facts: readonly ApprovedFact[],
  skills: readonly SkillEntry[],
  now: Date,
): ItemAssessment[] {
  const today = monthNow(now);
  const valid = facts.filter(({ payload }) => isValid(payload, today));
  const kindOf = new Map(valid.map(({ revisionId, payload }) => [revisionId, payload.kind]));
  const revisionOf = new Map(valid.map(({ factId, revisionId }) => [factId, revisionId]));
  const unfinished = new Set(
    facts.filter(({ payload }) => isUnfinished(payload, today)).map(({ revisionId }) => revisionId),
  );

  // A degree that is not finished shows only a part of what was asked for
  const capped = (item: Requirement, settled: ItemAssessment): ItemAssessment =>
    item.kind === 'degree' &&
    settled.status === 'met' &&
    settled.evidence.every((id) => unfinished.has(id))
      ? {
          ...settled,
          status: 'partial',
          reason: 'Your record shows this degree as not finished yet.',
        }
      : settled;

  const settle = (item: Requirement): ItemAssessment => {
    // its quote is not in the posting, so it may be invented: it keeps a choice open, and
    // nothing makes it met, the user's answer included
    if (item.sourceQuotes.length === 0) {
      return {
        itemId: item.id,
        status: 'unknown',
        evidence: [],
        reason: 'The posting does not say this word for word.',
        by: 'code',
      };
    }
    const answer = answers.find(({ itemId }) => itemId === item.id);
    if (answer?.answer === 'not_met') {
      return {
        itemId: item.id,
        status: 'not_met_confirmed',
        evidence: [],
        reason: 'You said that this does not apply to you.',
        by: 'user',
      };
    }
    const shown = answer?.factId ? revisionOf.get(answer.factId) : undefined;
    if (answer && shown !== undefined) {
      return {
        itemId: item.id,
        status: answer.answer as 'met' | 'partial',
        evidence: [shown],
        reason: 'You answered this with a fact.',
        by: 'user',
      };
    }
    const said = fromModel.find(({ itemId }) => itemId === item.id);
    const evidence = [
      ...new Set(said === undefined || said.status === 'unknown' ? [] : said.evidence),
    ].filter((id) => {
      const kind = kindOf.get(id);
      return kind !== undefined && canShow(item.kind, kind);
    });
    if (item.minYears !== null) {
      const backing = new Set([...evidence, ...backingSkill(facts, item.term, skills)]);
      const found = monthsBackedBy(facts, backing, now);
      const other =
        found.total > found.professional ? `, and ${yearsText(found.total)} with projects` : '';
      return {
        itemId: item.id,
        status: found.professional >= item.minYears * 12 ? 'met' : 'unknown',
        evidence: found.evidence,
        reason: `Your dated facts show ${yearsText(found.professional)} in jobs${other}. The posting asks for ${yearsText(Math.round(item.minYears * 12))}.`,
        by: 'code',
      };
    }
    const holds = (said?.status === 'met' || said?.status === 'partial') && evidence.length > 0;
    return {
      itemId: item.id,
      status: holds ? said.status : 'unknown',
      evidence: holds ? evidence : [],
      reason: holds ? said.reason : 'Your approved facts do not show this.',
      by: 'model',
    };
  };
  return analysis.groups.flatMap(({ items }) => items.map((item) => capped(item, settle(item))));
}
