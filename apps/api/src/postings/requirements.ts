import { randomUUID } from 'node:crypto';
import {
  MAX_SOURCE_QUOTES,
  type PostingAnalysis,
  type Requirement,
  type RequirementGroup,
} from '@resumetailor/shared';
import { contains, findWhole } from '../common/words.js';
import { orNull } from '../llm/tasks/fields.js';
import type { AnalyzedPosting } from '../llm/tasks/posting-analysis.js';
import { type SkillEntry, termIndex } from '../scoring/terms.js';

// Quotes are compared without case, spacing and the kind of quotation marks and dashes
export const comparable = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’‚′`]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

const withItems = (group: RequirementGroup, items: Requirement[]) => ({ ...group, items });

// Years are counted from dated work, so they belong to experience and to no degree or permit
function yearsOf({ kind, minYears }: Pick<Requirement, 'kind'> & { minYears: number }) {
  return minYears > 0 && ['years', 'skill', 'other'].includes(kind)
    ? { kind: 'years' as const, minYears }
    : // without a number there is nothing to count, so it is judged like a skill
      { kind: kind === 'years' ? ('skill' as const) : kind, minYears: null };
}

// Whether a quote offers the terms as a choice: each has a place of its own in it, and between the first and
// the last there is nothing but them, commas, spaces and "or", at least once. Nothing cleverer: an "and", or
// any other word, and each is asked for by itself.
function offersChoice(quote: string, terms: readonly string[]): boolean {
  const places: { from: number; to: number }[] = [];
  // the longest first, so "Developer" doesn't take its place inside "Developer Tools"
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    const free = (from: number) =>
      places.every((place) => from + term.length <= place.from || from >= place.to);
    const from = [...findWhole(quote, term)].find(free);
    if (from === undefined) {
      return false;
    }
    places.push({ from, to: from + term.length });
  }
  places.sort((a, b) => a.from - b.from);
  const between = places
    .slice(1)
    .flatMap(({ from }, i) => quote.slice(places[i]!.to, from).split(/[\s,]+/))
    .filter((word) => word !== '');
  return between.length > 0 && between.every((word) => word === 'or');
}

type Found = AnalyzedPosting['required'][number];

// The groups of one list: what a quote offers as a choice is one of them, and every other item its own
function groupsOf(found: readonly Found[], importance: Requirement['importance']) {
  const quoting = new Map<string, Found[]>();
  for (const item of found) {
    for (const quote of new Set(item.sourceQuotes.map(comparable))) {
      quoting.set(quote, [...(quoting.get(quote) ?? []), item]);
    }
  }
  const choices = new Map<Found, Found[]>();
  for (const [quote, all] of quoting) {
    const items = all.filter((item) => !choices.has(item));
    const terms = [...new Set(items.map(({ term }) => comparable(term)))];
    if (terms.length > 1 && offersChoice(quote, terms)) {
      items.forEach((item) => choices.set(item, items));
    }
  }
  return found.flatMap((item): RequirementGroup[] => {
    const choice = choices.get(item);
    // a choice stands where its first item does
    if (choice && choice[0] !== item) {
      return [];
    }
    return [
      {
        id: randomUUID(),
        mode: choice ? 'any_of' : 'all_of',
        items: (choice ?? [item]).map((side) => ({
          ...side,
          importance,
          ...yearsOf(side),
          id: randomUUID(),
        })),
      },
    ];
  });
}

// The duties are asked for only to keep them out of the two lists
const withIds = ({ title, company, required, preferred }: AnalyzedPosting): PostingAnalysis => ({
  title: orNull(title),
  company: orNull(company),
  groups: [...groupsOf(required, 'required'), ...groupsOf(preferred, 'preferred')],
  dropped: [],
});

// Drops the quotes that the posting doesn't have, and the requirements that are left without one. A choice
// is different: without one of its sides, the others would be asked for more strictly than the posting does.
// So a side without a quote stays, without quotes, as long as another side has one. It can never be met.
export function checkQuotes(analysis: PostingAnalysis, postingText: string): PostingAnalysis {
  const text = comparable(postingText);
  const dropped = [...analysis.dropped];
  const groups = analysis.groups.map((group) => {
    const items = group.items.map((item) => {
      const sourceQuotes = item.sourceQuotes.filter((quote) => contains(text, comparable(quote)));
      if (sourceQuotes.length === 0) {
        dropped.push({ term: item.term, quotes: item.sourceQuotes });
      }
      return { ...item, sourceQuotes };
    });
    const quoted = items.filter(({ sourceQuotes }) => sourceQuotes.length > 0);
    return withItems(group, group.mode === 'any_of' && quoted.length > 0 ? items : quoted);
  });
  return { ...analysis, groups: groups.filter(({ items }) => items.length > 0), dropped };
}

function merge(a: Requirement, b: Requirement): Requirement {
  // what a side without a quote says about itself counts for nothing beside one with a quote
  const quoted = [a, b].filter(({ sourceQuotes }) => sourceQuotes.length > 0);
  const said = quoted.length > 0 ? quoted : [a, b];
  return {
    ...a,
    importance: said.some(({ importance }) => importance === 'required') ? 'required' : 'preferred',
    hard: said.some(({ hard }) => hard),
    sourceQuotes: [...new Set([...a.sourceQuotes, ...b.sourceQuotes])].slice(0, MAX_SOURCE_QUOTES),
  };
}

// Merges what the posting asks for more than once. The strongest importance wins, and all quotes are kept.
// Other years are another requirement: "3 years, 5 preferred" are two.
export function dedupeRequirements(
  analysis: PostingAnalysis,
  skills: readonly SkillEntry[],
): PostingAnalysis {
  const canonical = termIndex(skills);
  const keyOf = ({ kind, term, minYears }: Requirement) =>
    `${kind}\n${canonical(term)}\n${minYears ?? ''}`;

  let groups = analysis.groups.map((group) => {
    const own = new Map<string, Requirement>();
    for (const item of group.items) {
      const earlier = own.get(keyOf(item));
      own.set(keyOf(item), earlier ? merge(earlier, item) : item);
    }
    return withItems(group, [...own.values()]);
  });

  // everything outside a choice has to be met anyway, so there it only needs to stand once
  const isChoice = ({ mode, items }: RequirementGroup) => mode === 'any_of' && items.length > 1;
  const kept = new Map<string, Requirement>();
  for (const importance of ['required', 'preferred'] as const) {
    for (const item of groups.filter((group) => !isChoice(group)).flatMap(({ items }) => items)) {
      if (item.importance === importance) {
        const earlier = kept.get(keyOf(item));
        kept.set(keyOf(item), earlier ? merge(earlier, item) : item);
      }
    }
  }
  const choices = new Map<string, RequirementGroup>();
  const choiceKey = ({ items }: RequirementGroup) => items.map(keyOf).sort().join('\n\n');
  for (const group of groups.filter(isChoice)) {
    const earlier = choices.get(choiceKey(group));
    choices.set(
      choiceKey(group),
      earlier
        ? withItems(
            earlier,
            earlier.items.map((item) =>
              merge(
                item,
                group.items.find((other) => keyOf(other) === keyOf(item))!,
              ),
            ),
          )
        : group,
    );
  }
  groups = groups.flatMap((group) => {
    if (isChoice(group)) {
      const choice = choices.get(choiceKey(group))!;
      return choice.id === group.id ? [choice] : [];
    }
    const items = group.items.flatMap((item) => {
      const winner = kept.get(keyOf(item))!;
      return winner.id === item.id ? [winner] : [];
    });
    return items.length > 0 ? [withItems(group, items)] : [];
  });
  return { ...analysis, groups };
}

// Turns what the model returned into the analysis that is kept
export const readAnalysis = (
  output: AnalyzedPosting,
  postingText: string,
  skills: readonly SkillEntry[],
): PostingAnalysis => dedupeRequirements(checkQuotes(withIds(output), postingText), skills);
