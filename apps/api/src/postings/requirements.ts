import {
  MAX_SOURCE_QUOTES,
  type PostingAnalysis,
  type Requirement,
  type RequirementGroup,
} from '@resumetailor/shared';
import { UNSPACED } from '../common/unspaced.js';
import { type SkillEntry, termIndex } from '../scoring/terms.js';

// Quotes are compared without case, spacing and the kind of quotation marks and dashes
const comparable = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’‚′`]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

// A letter or digit that a space would separate from the next word
const isWordPart = (char: string | undefined) =>
  char !== undefined && /[\p{L}\p{N}]/u.test(char) && !UNSPACED.test(char);

// "++" and "#" belong to a name: "C" is not found in "C++" or "C#". One "+" means "or more" or "and", and
// either mark before a letter joins two names: "BS+", "Java+Spring".
const cutsName = (last: string | undefined, rest: string) =>
  /\p{L}/u.test(last ?? '') && /^(?:\+\+|#)(?!\p{L})/u.test(rest);

// Whether the text holds the quote as whole words, so "Go" is not found in "Google"
function contains(text: string, quote: string): boolean {
  if (quote === '') {
    return false;
  }
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const cutsStart = isWordPart(quote[0]) && isWordPart(text[at - 1]);
    const end = at + quote.length;
    const cutsEnd =
      (isWordPart(quote.at(-1)) && isWordPart(text[end])) ||
      cutsName(quote.at(-1), text.slice(end, end + 4));
    if (!cutsStart && !cutsEnd) {
      return true;
    }
  }
  return false;
}

const withItems = (group: RequirementGroup, items: Requirement[]) => ({ ...group, items });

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
