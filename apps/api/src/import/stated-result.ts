import { randomUUID } from 'node:crypto';
import { Metric, VERBS } from '@resumetailor/shared';
import type { StatedResult } from '../llm/tasks/import-resume.js';

// Turns a result as a model stated it into one that a fact keeps. It is placed only where the accomplishment's
// line says it in one of the shapes below, and every piece of it is copied from the line. Anything else is left
// out: nothing is guessed, read for its meaning or worded here.

// an optional currency sign, digits and an optional "+", then nothing, "%", "x" or a unit of time or size
const AMOUNT =
  /^([$€£]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(\+?)(%|x| (?:ms|seconds?|minutes?|min|hours?|days?|weeks?|months?|years?|KB|MB|GB|TB))?$/i;
// what may follow a word or a number without being a piece of it
const WORD_END = /^(?=$| |[,.;)](?!\d))/;
// what may follow the last amount of a change or a range
const AMOUNT_END =
  /^(?=$|[,.;)](?!\d)| (?:by|in|within|for|through|using|with|while|and|across|after|over|during)(?![\p{L}\d-]))/iu;
// the words that don't say what a count is of, so its lead-in goes back past them
const FILLER = new RegExp(
  `(?:^| )(?:${[
    'a|an|the|more|less|up|to|at|about|around|approximately|approx|circa|estimated|est|roughly|some|nearly',
    'almost|virtually|practically|typically|potentially|projected|expected|average|average of|over|under|above',
    'below|beyond|past|within|near|close to|shy of|north of|excess of|upwards? of|than|least|most|up to',
    'as much as|as many as|as high as|as little as|as low as|between|between \\S+ and',
  ].join('|')})$`,
  'i',
);
const DIRECTION = new Map(
  (['decrease', 'increase'] as const).flatMap((direction) =>
    VERBS[direction].map((verb) => [verb, direction] as const),
  ),
);
// the fields that each kind keeps
const USED: Record<Metric['type'], string[]> = {
  change: ['direction', 'subject', 'amount', 'period'],
  from_to: ['subject', 'from', 'to', 'period'],
  count: ['what', 'amount', 'period'],
};

const oneSpace = (text: string) => text.replace(/\s+/g, ' ').trim();
const fold = (text: string) => oneSpace(text).toLowerCase();
// A stated piece as a pattern that matches its text alone. It is cut to more than any line holds, so that it is
// still not found: a very long pattern overflows the stack.
const piece = (stated: string) =>
  `(${oneSpace(stated)
    .slice(0, 1001)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`;
// where a shape stands in a line, never starting within a word or a number
const places = (line: string, shape: string) => [
  ...line.matchAll(new RegExp(`(?<![^ (])${shape}`, 'giu')),
];
const endsAs = (line: string, match: RegExpExecArray, end: RegExp) =>
  end.test(line.slice(match.index + match[0].length));

// the only place of a shape in a line, if what follows it there is allowed
function only(line: string, shape: string, end: RegExp) {
  const [match, second] = places(line, shape);
  return match && !second && endsAs(line, match, end) ? match : null;
}

function amountOf(written: string) {
  const [, sign = '', digits, plus, suffix = ''] = AMOUNT.exec(written) ?? [];
  // one unit at most
  if (digits === undefined || (sign && suffix)) {
    return null;
  }
  return {
    value: Number(digits.replaceAll(',', '')),
    atLeast: plus === '+',
    unit: sign || suffix.trim() || null,
    // a unit of time or size, which a count has none of
    word: suffix.startsWith(' '),
  };
}

// The words before a count's number, back to the first that says something, or '' when they aren't plain words
function leadIn(head: string): string {
  const words = head.split(' ').filter(Boolean);
  let end = words.length;
  // a few words at a time, so that a long line takes no time
  let filler = FILLER.exec(words.slice(-3).join(' '));
  while (filler && end > 0) {
    end -= filler[0].trim().split(' ').length;
    filler = FILLER.exec(words.slice(Math.max(0, end - 3), end).join(' '));
  }
  const lead = end > 0 ? words.slice(end - 1) : [];
  return lead.every((word) => /^\p{L}[\p{L}'’-]*$/u.test(word)) ? lead.join(' ') : '';
}

// "<verb> <subject> by <amount>"
function change(stated: StatedResult, line: string) {
  const verbs = [...DIRECTION.keys()].join('|');
  const shape = `(${verbs}) ${piece(stated.subject)} by ${piece(stated.amount)}`;
  const [, verb = '', subject, written = ''] = only(line, shape, AMOUNT_END) ?? [];
  const direction = DIRECTION.get(verb.toLowerCase());
  const amount = amountOf(written);
  // only a count may be "or more", and a stated direction must be the verb's
  return amount && !amount.atLeast && ['', direction].includes(fold(stated.direction))
    ? { direction, subject, by: amount.value, unit: amount.unit }
    : null;
}

// "<subject> from <amount> to <amount>"
function range(stated: StatedResult, line: string) {
  const shape = `${piece(stated.subject)} from ${piece(stated.from)} to ${piece(stated.to)}`;
  const [, subject, first = '', last = ''] = only(line, shape, AMOUNT_END) ?? [];
  const from = amountOf(first);
  const to = amountOf(last);
  return from && to && !from.atLeast && !to.atLeast && from.unit === to.unit
    ? { subject, from: from.value, to: to.value, unit: from.unit }
    : null;
}

// "<lead-in> <amount> <what>"
function count(stated: StatedResult, line: string) {
  const match = only(line, `${piece(stated.amount)} ${piece(stated.what)}`, WORD_END);
  const amount = amountOf(match?.[1] ?? '');
  if (!match || !amount || amount.word) {
    return null;
  }
  const { value, atLeast, unit } = amount;
  return { lead: leadIn(line.slice(0, match.index)), value, atLeast, unit, what: match[2] };
}

const SHAPES = { change, from_to: range, count };

// a time span as the line writes it, or null when the line doesn't state it word for word
const periodOf = (stated: string, line: string) =>
  places(line, piece(stated)).find((match) => endsAs(line, match, WORD_END))?.[1] || null;

// Whether a field that the kind doesn't use holds something else than a kept value, which might change what
// the rest says
function saysMore(stated: StatedResult, kept: Metric): boolean {
  const used = USED[kept.type];
  const repeats = Object.entries(stated).flatMap(([field, value]) =>
    used.includes(field) ? [fold(value)] : [],
  );
  // a direction beside a range may only say what its two values show
  const shown = kept.type === 'from_to' && (kept.to < kept.from ? 'decrease' : 'increase');
  return Object.entries(stated).some(
    ([field, value]) =>
      field !== 'type' &&
      !used.includes(field) &&
      !['', ...repeats].includes(fold(value)) &&
      !(field === 'direction' && fold(value) === shown),
  );
}

export function resultOf(stated: StatedResult, text: string): Metric | null {
  const line = oneSpace(text);
  const parts = SHAPES[stated.type](stated, line);
  if (!parts) {
    return null;
  }
  const { data } = Metric.safeParse({
    id: randomUUID(),
    type: stated.type,
    period: periodOf(stated.period, line),
    ...parts,
  });
  return data && !saysMore(stated, data) ? data : null;
}
