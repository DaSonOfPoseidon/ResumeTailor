import {
  AccomplishmentFields,
  amountText,
  type FactPayload,
  type FactSuggestion,
  type Metric,
  type ResultDraft,
} from '@resumetailor/shared';
import { findWhole, lowered } from '../common/words.js';
import { amountOf, resultOf, uncut } from '../import/stated-result.js';
import type { FoundDetails } from '../llm/tasks/find-details.js';
import { flat } from '../llm/tasks/fields.js';
import { type SkillEntry, termIndex } from '../scoring/terms.js';

// Turns what a model read out of an achievement's line into what is suggested for it. Code only: an amount or a
// skill that doesn't stand in the line is dropped. A result that code can't place becomes a draft: what the model
// read. Its amounts and words stand in the line; whether they belong together, and which way it went, is for the
// user to say in the form, and it can't be saved before. That is a decision, not an oversight.

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;
type Result = FoundDetails['results'][number];

// Where the line holds `stated` as it is and by itself: after a blank or "(", and before a blank, the end, or
// marks that end a phrase. Case aside.
function* places(line: string, stated: string) {
  const [haystack, needle] = [lowered(line), lowered(flat(stated))];
  if (needle === '') {
    return;
  }
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    if ((at === 0 || ' ('.includes(line[at - 1]!)) && /^[,.;:)]*(?: |$)/.test(line.slice(end))) {
      yield { at, end, text: line.slice(at, end) };
    }
  }
}

// What makes a bare number another amount: a unit, a share, a multiple or a scale that follows it, or a
// currency that stands apart before it
const SCALE =
  /^ (?:%|(?:x|percent|percentage|pct|hundreds?|thousands?|millions?|billions?|trillions?|k|m|mn|bn|hrs?|mins|secs?|mos|yrs?|wks?|[kmg]?bps|usd|eur|gbp)(?![\p{L}\p{N}]))/iu;
const CURRENCY_BEFORE = /(?:[$€£]|(?<![\p{L}\p{N}])(?:usd|eur|gbp)) $/iu;

// Whether the number stands there without what belongs to it
function cut(number: string, before: string, after: string): boolean {
  const [, word] = /^ (\p{L}+)/u.exec(after) ?? [];
  return (
    CURRENCY_BEFORE.test(before.slice(-5)) ||
    SCALE.test(after) ||
    (word !== undefined && amountOf(`${number} ${word}`) !== null)
  );
}

// The places where the line holds the stated number whole, each with its reading
function amountsIn(line: string, stated: string) {
  return [...places(line, stated)].flatMap(({ at, end, text }) => {
    const amount = amountOf(text);
    return amount && !cut(text, line.slice(0, at), line.slice(end)) ? [{ at, end, ...amount }] : [];
  });
}

// the words as the line writes them, or none where it doesn't hold them, they are too long for their field, or
// they hold one of a pair of marks without the other
function copied(line: string, stated: string, max: number): string {
  const [found] = places(line, stated);
  return found && found.text.length <= max && uncut(found.text) ? found.text : '';
}

// A word of a lead-in: letters and digits, with a currency sign before them, marks that join them, and "+", "#"
// or "%" after them
const PLAIN =
  /^(?:&|[$€£]?[\p{L}\p{M}\p{N}]+(?:(?:['’./&_-]|(?<=\d)[,:](?=\d))[\p{L}\p{M}\p{N}]+)*[+#%]*)$/u;

// The one or two words right before the number, as far back as they are plain: any other mark may part a phrase
function leadOf(before: string): string {
  const words = before.trim().split(' ').slice(-2);
  const lead = words.slice(words.findLastIndex((word) => !PLAIN.test(word)) + 1).join(' ');
  return lead.length > 60 ? '' : lead;
}

function changeOf({ subject, amount }: Result, line: string): ResultDraft | null {
  const [by] = amountsIn(line, amount);
  // only a count may be "or more"
  return by && !by.atLeast
    ? {
        type: 'change',
        direction: null,
        subject: copied(line, subject, 200),
        by: by.value,
        unit: by.unit,
      }
    : null;
}

function rangeOf({ subject, from, to }: Result, line: string): ResultDraft | null {
  const [first] = amountsIn(line, from);
  const [last] = amountsIn(line, to);
  // it has one unit, and no "or more"
  return first && last && !first.atLeast && !last.atLeast && first.unit === last.unit
    ? {
        type: 'from_to',
        subject: copied(line, subject, 200),
        from: first.value,
        to: last.value,
        unit: first.unit,
      }
    : null;
}

function countOf({ amount, what }: Result, line: string): ResultDraft | null {
  const found = amountsIn(line, amount);
  const counted = copied(line, what, 200);
  // of a number that stands twice, the one that the counted words follow
  const next = ` ${lowered(counted)}`;
  const number = found.find(({ end }) => lowered(line.slice(end)).startsWith(next)) ?? found[0];
  return number
    ? {
        type: 'count',
        lead: leadOf(line.slice(0, number.at)),
        value: number.value,
        atLeast: number.atLeast,
        unit: number.unit,
        what: counted,
      }
    : null;
}

const DRAFTS = { change: changeOf, from_to: rangeOf, count: countOf };

// The amounts of a result as they are written
function amountsOf(result: Metric | ResultDraft): string {
  const values =
    result.type === 'count'
      ? [result.value]
      : result.type === 'change'
        ? [result.by]
        : [result.from, result.to];
  return values.map((value) => amountText(value, result.unit).toLowerCase()).join(' ');
}

// The same for two readings of one result: its amounts, and the words for what they measure or count
const readingOf = (result: Metric | ResultDraft) =>
  `${amountsOf(result)} ${lowered(result.type === 'count' ? result.what : result.subject)}`;

// How often the line holds the amounts of a stated result
function timesIn(line: string, { type, amount, from, to }: Result): number {
  const times = (stated: string) => amountsIn(line, stated).length;
  return type === 'from_to' ? Math.min(times(from), times(to)) : times(amount);
}

function resultsOf(stated: Result[], { use, text, metrics }: Accomplishment) {
  // a quoted line is used word for word, so a result would say nothing
  if (use === 'quote_only') {
    return { results: [], drafts: [] };
  }
  const line = flat(text);
  const readings = new Set<string>();
  // how often each amounts are spoken for: by the results of the fact, or else by the one that is ticked
  const accounted = new Map<string, number>();
  const account = (result: Metric) => {
    const amounts = amountsOf(result);
    accounted.set(amounts, (accounted.get(amounts) ?? 0) + 1);
    readings.add(readingOf(result));
  };
  // Whether it is no reading that is there already, and the line holds its amounts more often than they are
  // spoken for
  const another = (draft: ResultDraft, from: Result) => {
    const taken = accounted.get(amountsOf(draft));
    return !readings.has(readingOf(draft)) && (taken === undefined || timesIn(line, from) > taken);
  };
  metrics.forEach(account);
  const results: Metric[] = [];
  const unplaced: Result[] = [];
  for (const result of stated) {
    const metric = resultOf(result, line);
    // Only one result of some amounts is ticked, and none that the fact may hold in other words. Any other can
    // only be a draft, which takes no place from another one.
    if (metric && !accounted.has(amountsOf(metric))) {
      results.push(metric);
      account(metric);
    } else {
      unplaced.push(result);
    }
  }
  // after all the ticked ones, so that none of them is offered as a draft too
  const drafts: ResultDraft[] = [];
  for (const result of unplaced) {
    const draft = DRAFTS[result.type](result, line);
    if (draft && another(draft, result)) {
      drafts.push(draft);
      readings.add(readingOf(draft));
    }
  }
  return { results, drafts };
}

export type Known = {
  dictionary: readonly SkillEntry[];
  // the skills of the approved facts
  record: readonly string[];
};

function skillsOf(
  stated: string[],
  { text, skills }: Accomplishment,
  { dictionary, record }: Known,
): FactSuggestion['skills'] {
  const line = flat(text);
  const canonical = termIndex(dictionary);
  const names = dictionary.flatMap((entry) => [entry.canonical, ...entry.synonyms]);
  const known = new Set([...names, ...record].map(canonical));
  const taken = new Set(skills.map(canonical));
  const found: FactSuggestion['skills'] = [];
  for (const skill of stated) {
    const wanted = flat(skill);
    const [at] = findWhole(lowered(line), lowered(wanted));
    if (at === undefined || !/[\p{L}\p{N}]/u.test(wanted)) {
      continue;
    }
    // as the line writes it
    const name = line.slice(at, at + wanted.length);
    const term = canonical(name);
    if (!taken.has(term) && AccomplishmentFields.shape.skills.safeParse([name]).success) {
      taken.add(term);
      found.push({ name, sure: known.has(term) });
    }
  }
  return found;
}

export function detailsOf(
  reply: FoundDetails,
  payload: Accomplishment,
  known: Known,
): FactSuggestion {
  return {
    ...resultsOf(reply.results, payload),
    skills: skillsOf(reply.skills, payload, known),
  };
}
