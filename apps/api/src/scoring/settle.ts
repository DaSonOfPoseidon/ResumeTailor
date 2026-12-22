import type { FactKind, ItemAssessment, PostingAnalysis, Requirement } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { backingSkill, monthsBackedBy } from './experience.js';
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
  const kindOf = new Map(facts.map(({ revisionId, payload }) => [revisionId, payload.kind]));
  const revisionOf = new Map(facts.map(({ factId, revisionId }) => [factId, revisionId]));

  const settle = (item: Requirement): ItemAssessment => {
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
  return analysis.groups.flatMap(({ items }) => items.map(settle));
}
