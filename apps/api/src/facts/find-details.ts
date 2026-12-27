import { randomUUID } from 'node:crypto';
import {
  AccomplishmentFields,
  amountText,
  type FactPayload,
  type FactSuggestion,
  Metric,
  VERBS,
  wordingsOf,
} from '@resumetailor/shared';
import { contains, findWhole, lowered } from '../common/words.js';
import { amountOf, END, resultOf, uncut } from '../import/stated-result.js';
import type { FoundDetails } from '../llm/tasks/find-details.js';
import { flat } from '../llm/tasks/fields.js';
import { type SkillEntry, termIndex } from '../scoring/terms.js';

// Turns what a model read out of an achievement's line into what is suggested for it. Code only: a result or a
// skill that doesn't stand in the line is dropped.

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;
type Result = FoundDetails['results'][number];
type Suggested = FactSuggestion['results'][number];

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

// "<subject> ... by <amount>" or "<subject> ... from <amount> to <amount>": the pieces in the line's order, and
// after the last amount only what an import allows there, so that nothing of it is cut off
function placed(line: string, subject: string, phrase: string) {
  for (const found of places(line, phrase)) {
    const [before] = places(line.slice(0, found.at), subject);
    if (before && END.test(line.slice(found.end))) {
      return { subject: before.text, phrase: found.text, head: line.slice(0, found.at) };
    }
  }
  return null;
}

// whether a verb of the line says the opposite of the direction, anywhere before the amount
const denied = (head: string, direction: Result['direction']) =>
  VERBS[direction === 'increase' ? 'decrease' : 'increase'].some((verb) =>
    contains(lowered(head), verb),
  );

function changeOf({ direction, subject, amount }: Result, line: string) {
  const found = placed(line, subject, `by ${flat(amount)}`);
  const read = found && amountOf(found.phrase.slice('by '.length));
  return read && !read.atLeast && !denied(found.head, direction)
    ? { type: 'change', direction, subject: found.subject, by: read.value, unit: read.unit }
    : null;
}

function rangeOf({ subject, ...stated }: Result, line: string) {
  const [from, to] = [flat(stated.from), flat(stated.to)];
  const found = placed(line, subject, `from ${from} to ${to}`);
  if (!found) {
    return null;
  }
  const start = 'from '.length;
  const first = amountOf(found.phrase.slice(start, start + from.length));
  const last = amountOf(found.phrase.slice(-to.length));
  return first && last && !first.atLeast && !last.atLeast && first.unit === last.unit
    ? {
        type: 'from_to',
        subject: found.subject,
        from: first.value,
        to: last.value,
        unit: first.unit,
      }
    : null;
}

// "<lead-in> <amount> <what>", where the lead-in is all of the line before the number, and what follows is
// what an import allows there: both as in an import
function countOf({ amount, what }: Result, line: string) {
  const number = flat(amount);
  const counted = flat(what);
  if (counted === '') {
    return null;
  }
  const [found] = places(line, `${number} ${counted}`);
  const read = found && amountOf(found.text.slice(0, number.length));
  // a count has no unit of time or size
  return read && !read.word && END.test(line.slice(found.end))
    ? {
        type: 'count',
        lead: line.slice(0, found.at).trim(),
        value: read.value,
        atLeast: read.atLeast,
        unit: read.unit,
        what: found.text.slice(number.length + 1),
      }
    : null;
}

const LOOSE = { change: changeOf, from_to: rangeOf, count: countOf };

// The numbers all stand in the line, but code can't confirm that it says this of them
function looseResultOf(stated: Result, line: string): Metric | null {
  const parts = LOOSE[stated.type](stated, line);
  const { data } = Metric.safeParse(parts && { id: randomUUID(), period: null, ...parts });
  return data && wordingsOf(data).every(uncut) ? data : null;
}

// The amounts of a result as they are written: a fact that has them needs no second result with them
function amountsOf(metric: Metric): string {
  const values =
    metric.type === 'count'
      ? [metric.value]
      : metric.type === 'change'
        ? [metric.by]
        : [metric.from, metric.to];
  return values.map((value) => amountText(value, metric.unit).toLowerCase()).join(' ');
}

function resultsOf(stated: Result[], { use, text, metrics }: Accomplishment): Suggested[] {
  // a quoted line is used word for word, so a result would say nothing
  if (use === 'quote_only') {
    return [];
  }
  const line = flat(text);
  const held = new Set(metrics.map(amountsOf));
  const found = new Map<string, Suggested>();
  for (const result of stated) {
    const exact = resultOf(result, line);
    const metric = exact ?? looseResultOf(result, line);
    if (!metric || held.has(amountsOf(metric))) {
      continue;
    }
    // the wording without a time span: two readings of one result differ in nothing else
    const key = wordingsOf(metric)[0]!;
    if (exact || !found.has(key)) {
      found.set(key, { metric, sure: exact !== null });
    }
  }
  return [...found.values()];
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
    results: resultsOf(reply.results, payload),
    skills: skillsOf(reply.skills, payload, known),
  };
}
