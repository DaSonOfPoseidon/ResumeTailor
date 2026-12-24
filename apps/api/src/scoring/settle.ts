import {
  type FactKind,
  graduationOf,
  type ItemAssessment,
  type PostingAnalysis,
  type Requirement,
} from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { comparable, listedTerms } from '../postings/requirements.js';
import { backingSkill, monthNow, monthOf, monthsBackedBy, namingWork } from './experience.js';
import { type SkillEntry, termIndex } from './terms.js';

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
// A project's own fact says what heads it, and shows nothing by itself: its accomplishments do.
export const canShow = (requirement: Requirement['kind'], fact: FactKind) =>
  fact !== 'project' && (SHOWN_BY[requirement] ?? fact) === fact;

// A fact shows nothing before it starts, and a certification nothing once it may have expired: of a year
// alone, only January is sure.
export function isValid(payload: ApprovedFact['payload'], today: number): boolean {
  // the single date of an education is its graduation, not its start
  const start =
    payload.kind === 'certification'
      ? payload.issued
      : 'period' in payload && !(payload.kind === 'education' && graduationOf(payload.period))
        ? payload.period?.start
        : null;
  if (start && monthOf(start, 1) > today) {
    return false;
  }
  return (
    payload.kind !== 'certification' ||
    payload.expires === null ||
    monthOf(payload.expires, 1) >= today
  );
}

// Still being earned. A year alone may be over, so only a later one says that.
function isUnfinished(payload: ApprovedFact['payload'], today: number): boolean {
  if (payload.kind !== 'education') {
    return false;
  }
  const end = graduationOf(payload.period) ?? payload.period.end;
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

  // A degree that is not finished shows only a part of what was asked for, whatever that was called
  const capped = (settled: ItemAssessment): ItemAssessment =>
    settled.status === 'met' && settled.evidence.every((id) => unfinished.has(id))
      ? { ...settled, status: 'partial', reason: 'The degree that shows this is not finished yet.' }
      : settled;

  // The approved facts that name the skill itself: a claim of it, or work that lists it
  const canonical = termIndex(skills);
  const naming = (term: string): string[] => {
    const work = backingSkill(valid, term, skills);
    return valid
      .filter(
        ({ revisionId, payload }) =>
          work.has(revisionId) ||
          (payload.kind === 'skill_claim' && canonical(payload.skill) === canonical(term)),
      )
      .map(({ revisionId }) => revisionId);
  };

  // the terms that each quote of the posting lists, of those that it asks for as something to know
  const quoted = new Map<string, Set<string>>();
  for (const { kind, term, sourceQuotes } of analysis.groups.flatMap(({ items }) => items)) {
    if (['years', 'skill', 'other'].includes(kind)) {
      for (const quote of sourceQuotes.map(comparable)) {
        quoted.set(quote, (quoted.get(quote) ?? new Set()).add(comparable(term)));
      }
    }
  }
  const listed = new Map(
    [...quoted].map(([quote, terms]) => [quote, listedTerms(quote, [...terms])]),
  );
  const known = new Set(
    [
      ...skills.map((entry) => entry.canonical),
      ...facts.flatMap(({ payload }) =>
        payload.kind === 'skill_claim'
          ? [payload.skill]
          : payload.kind === 'accomplishment'
            ? payload.skills
            : [],
      ),
    ].map(canonical),
  );
  // Years of a named tool are those of the work that names it: a skill that is known, or a term of one word
  // that the posting lists with others. For the rest, such as "software development", any work that the model
  // cites counts.
  const namesTool = ({ term, sourceQuotes }: Requirement) => {
    const written = comparable(term);
    return (
      known.has(canonical(term)) ||
      (!written.includes(' ') &&
        sourceQuotes.some((quote) => listed.get(comparable(quote))?.has(written)))
    );
  };

  // Years are counted from dated work, and nobody's word replaces that
  const countYears = (
    item: Requirement,
    minYears: number,
    cited: string[],
    answered: string | undefined,
  ): ItemAssessment => {
    const named = namesTool(item);
    const backing = new Set(
      named
        ? namingWork(facts, item.term, skills)
        : [...cited, ...backingSkill(facts, item.term, skills)],
    );
    // what the user answered with is their word that it belongs here
    if (answered !== undefined) {
      backing.add(answered);
    }
    const found = monthsBackedBy(facts, backing, now);
    const other =
      found.total > found.professional ? `, and ${yearsText(found.total)} with projects` : '';
    return {
      itemId: item.id,
      status: found.professional >= minYears * 12 ? 'met' : 'unknown',
      evidence: found.evidence,
      reason: `Your dated facts ${named && answered === undefined ? 'that name it ' : ''}show ${yearsText(found.professional)} in jobs${other}. The posting asks for ${yearsText(Math.round(minYears * 12))}.`,
      by: 'code',
    };
  };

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
    const said = fromModel.find(({ itemId }) => itemId === item.id);
    const evidence = [
      ...new Set(said === undefined || said.status === 'unknown' ? [] : said.evidence),
    ].filter((id) => {
      const kind = kindOf.get(id);
      return kind !== undefined && canShow(item.kind, kind);
    });
    const counted =
      item.minYears === null ? undefined : countYears(item, item.minYears, evidence, shown);
    if (answer && shown !== undefined) {
      if (counted?.status === 'met') {
        return counted;
      }
      // the user's word is enough for a part of the years that no dates show
      return {
        itemId: item.id,
        status: counted ? 'partial' : (answer.answer as 'met' | 'partial'),
        evidence: [...new Set([shown, ...(counted?.evidence ?? [])])],
        reason: ['You answered this with a fact.', counted?.reason].filter(Boolean).join(' '),
        by: 'user',
      };
    }
    if (counted) {
      return counted;
    }
    const holds = (said?.status === 'met' || said?.status === 'partial') && evidence.length > 0;
    // a model overlooks a skill that stands in its own list, so what is named is met without it
    const named = !holds && item.kind === 'skill' ? naming(item.term) : [];
    if (named.length > 0) {
      return {
        itemId: item.id,
        status: 'met',
        evidence: named,
        reason: 'Your facts name this skill.',
        by: 'code',
      };
    }
    return {
      itemId: item.id,
      status: holds ? said.status : 'unknown',
      evidence: holds ? evidence : [],
      reason: holds ? said.reason : 'Your approved facts do not show this.',
      by: 'model',
    };
  };
  return analysis.groups.flatMap(({ items }) => items.map((item) => capped(settle(item))));
}
