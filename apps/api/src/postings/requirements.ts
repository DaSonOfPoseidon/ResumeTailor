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

// Where the terms stand in a quote, in its order, each with what parts it from the next one. A term has a
// place of its own, the longest first, so "Developer" doesn't take its place inside "Developer Tools". One
// without such a place is left out.
function placeTerms(quote: string, terms: readonly string[]) {
  const places: { term: string; from: number; to: number }[] = [];
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    const free = (from: number) =>
      places.every((place) => from + term.length <= place.from || from >= place.to);
    const from = [...findWhole(quote, term)].find(free);
    if (from !== undefined) {
      places.push({ term, from, to: from + term.length });
    }
  }
  places.sort((a, b) => a.from - b.from);
  return places.map(({ term, to }, i) => {
    const after = places[i + 1];
    const gap = after ? quote.slice(to, after.from) : '';
    const words = gap.split(/[\s,]+/).filter((word) => word !== '');
    // two terms side by side are one phrase, such as "AWS Lambda": a comma or a word parts two things
    return { term, words, parted: words.length > 0 || gap.includes(',') };
  });
}

const OR = new Set(['or', 'and/or']);

// Whether a quote offers the terms as one choice: it has them all, and from the first to the last each is parted
// from the next by commas, spaces, "or" and "and/or". One of the two words parts the last two, and after it no
// comma stands alone: "Java or Kotlin, Python or Go" are two choices. Nothing cleverer: then, as with an "and",
// a "/" or any other word, each term is asked for by itself. So in "Java/Kotlin or Scala" all three are, which
// errs on the strict side.
function offersChoice(quote: string, terms: readonly string[]): boolean {
  const places = placeTerms(quote, terms);
  const between = places.slice(0, -1);
  const worded = between.map(({ words }) => words.length > 0);
  return (
    places.length === terms.length &&
    between.every(({ parted, words }) => parted && words.every((word) => OR.has(word))) &&
    worded.at(-1) === true &&
    worded.every((word, i) => word || !worded[i - 1])
  );
}

type Found = AnalyzedPosting['required'][number];

// The groups of one list: what a quote of the posting offers as a choice is one of them. An item is also a
// group of its own when it stands in no choice, or when a quote apart from its choices asks for it.
function groupsOf(found: readonly Found[], importance: Requirement['importance'], posting: string) {
  const inPosting = (quote: string) => contains(posting, comparable(quote));
  const quoting = new Map<string, Found[]>();
  for (const item of found) {
    // an invented quote must not tie what the posting asks for separately
    for (const quote of new Set(item.sourceQuotes.filter(inPosting).map(comparable))) {
      quoting.set(quote, [...(quoting.get(quote) ?? []), item]);
    }
  }
  const choices = [...quoting].filter(([quote, sides]) => {
    const terms = [...new Set(sides.map(({ term }) => comparable(term)))];
    return terms.length > 1 && offersChoice(quote, terms);
  });
  const group = (mode: RequirementGroup['mode'], items: readonly Found[]): RequirementGroup => ({
    id: randomUUID(),
    mode,
    items: items.map((item) => ({ ...item, importance, ...yearsOf(item), id: randomUUID() })),
  });
  return found.flatMap((item): RequirementGroup[] => {
    const mine = choices.filter(([, sides]) => sides.includes(item));
    // a choice stands where its first item does
    const begun = mine
      .filter(([, sides]) => sides[0] === item)
      .map(([quote, sides]) =>
        group(
          'any_of',
          sides.map((side) => ({
            ...side,
            sourceQuotes: side.sourceQuotes.filter((own) => contains(quote, comparable(own))),
          })),
        ),
      );
    if (mine.length === 0) {
      return [group('all_of', [item])];
    }
    const apart = item.sourceQuotes.filter(
      (own) => inPosting(own) && !mine.some(([quote]) => contains(quote, comparable(own))),
    );
    return apart.length > 0
      ? [...begun, group('all_of', [{ ...item, sourceQuotes: apart }])]
      : begun;
  });
}

// The duties are asked for only to keep them out of the two lists
function withIds(output: AnalyzedPosting, postingText: string): PostingAnalysis {
  const { title, company, required, preferred } = output;
  const posting = comparable(postingText);
  return {
    title: orNull(title),
    company: orNull(company),
    groups: [
      ...groupsOf(required, 'required', posting),
      ...groupsOf(preferred, 'preferred', posting),
    ],
    dropped: [],
  };
}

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
  // A term that was cut may stand for another requirement with the same beginning, so it is merged only with
  // one of the same quotes
  const keyOf = ({ id, kind, term, minYears, sourceQuotes }: Requirement) => {
    const key = `${kind}\n${canonical(term)}\n${minYears ?? ''}`;
    if (!term.endsWith('…')) {
      return key;
    }
    const quotes = [...new Set(sourceQuotes.map(comparable))].sort();
    return quotes.length > 0 ? [key, ...quotes].join('\n') : id;
  };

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
): PostingAnalysis =>
  dedupeRequirements(checkQuotes(withIds(output, postingText), postingText), skills);
