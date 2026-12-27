import { randomUUID } from 'node:crypto';
import { amountText, Metric, numbersIn, VERBS, wordingsOf } from '@resumetailor/shared';
import type { StatedResult } from '../llm/tasks/import-resume.js';

// Turns a result as a model stated it into one that a fact keeps. It is placed only where the accomplishment's
// line says it in one of the shapes below, and every piece of it is copied from the line. Anything else is left
// out: nothing is guessed, read for its meaning or worded here.

// an optional currency sign, digits and an optional "+", then nothing, "%", "x" or a unit of time or size
const AMOUNT =
  /^([$€£]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(\+?)(%|x| (?:ms|seconds?|minutes?|min|hours?|days?|weeks?|months?|years?|KB|MB|GB|TB))?$/i;
// What may follow the last amount of a change or a range, what a count counted, and a time span, so that none
// of them is cut from what goes on: "2 hours and 30 minutes", "40 hours per week", "40 users or more"
export const END =
  /^(?=[,.;)]*$|[,;)]? (?:by|in|within|for|through|using|with|while|across|after|over|during)(?![\p{L}\d-]))/iu;
const DIRECTION = new Map(
  (['decrease', 'increase'] as const).flatMap((direction) =>
    VERBS[direction].map((verb) => [verb, direction] as const),
  ),
);
const VERB = `(?:${[...DIRECTION.keys()].join('|')})`;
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
const after = (line: string, match: RegExpExecArray) => line.slice(match.index + match[0].length);

// The only place of a shape in a line, never starting within a word or a number, if what follows it there is
// allowed
function only(line: string, shape: string) {
  const [match, second] = line.matchAll(new RegExp(`(?<![^ (])${shape}`, 'giu'));
  return match && !second && END.test(after(line, match)) ? match : null;
}

// the time span as the line writes it right after the result, or null: one from elsewhere may be of another
function periodAfter(stated: string, line: string, match: RegExpExecArray) {
  const rest = after(line, match);
  const found = new RegExp(`^ ${piece(stated)}`, 'iu').exec(rest);
  return (found && END.test(rest.slice(found[0].length)) && found[1]) || null;
}

export function amountOf(written: string) {
  // "90%+" is read as "90+%": the "+" of "or more" may stand on either side of "%" and "x"
  const [, sign = '', digits, plus, suffix = ''] =
    AMOUNT.exec(written.replace(/(%|x)\+$/i, '+$1')) ?? [];
  // one unit at most
  if (digits === undefined || (sign && suffix)) {
    return null;
  }
  const plain = digits.replaceAll(',', '');
  const value = Number(plain);
  // The amount is written back from its value, which may round it or drop a zero: the digits must stay those
  // of the line
  if (amountText(value, null).replaceAll(',', '') !== plain) {
    return null;
  }
  return {
    value,
    atLeast: plus === '+',
    unit: sign || suffix.trim() || null,
    // a unit of time or size, which a count has none of
    word: suffix.startsWith(' '),
  };
}

// "<verb> <subject> " and the rest of a shape, at the start of the line: a word before the verb may turn it
// round, and nothing but a verb of the table is known to say what the values did
function verbed(stated: StatedResult, line: string, rest: string) {
  const match = only(line, `^(${VERB}) ${piece(stated.subject)} ${rest}`);
  const [, verb = '', subject = '', ...amounts] = match ?? [];
  const direction = DIRECTION.get(verb.toLowerCase());
  return match && direction ? { match, direction, subject, amounts: amounts.map(amountOf) } : null;
}

// "<verb> <subject> by <amount>"
function change(stated: StatedResult, line: string) {
  const found = verbed(stated, line, `by ${piece(stated.amount)}`);
  const amount = found?.amounts[0];
  // only a count may be "or more", and a stated direction must be the verb's
  if (
    !found ||
    !amount ||
    amount.atLeast ||
    !['', found.direction].includes(fold(stated.direction))
  ) {
    return null;
  }
  const { direction, subject, match } = found;
  const period = periodAfter(stated.period, line, match);
  return { direction, subject, by: amount.value, unit: amount.unit, period };
}

// "<verb> <subject> from <amount> to <amount>", where the verb agrees with the two values
function range(stated: StatedResult, line: string) {
  const found = verbed(stated, line, `from ${piece(stated.from)} to ${piece(stated.to)}`);
  const [from, to] = found?.amounts ?? [];
  if (!found || !from || !to || from.atLeast || to.atLeast || from.unit !== to.unit) {
    return null;
  }
  const { direction, subject, match } = found;
  const period = periodAfter(stated.period, line, match);
  return direction === (to.value < from.value ? 'decrease' : 'increase')
    ? { subject, from: from.value, to: to.value, unit: from.unit, period }
    : null;
}

// "<lead-in> <amount> <what>", where the lead-in is all of the line before the number, so that nothing that
// qualifies it is left behind. One too long for its field isn't placed.
function count(stated: StatedResult, line: string) {
  const match = only(line, `${piece(stated.amount)} ${piece(stated.what)}`);
  const amount = amountOf(match?.[1] ?? '');
  const head = line.slice(0, match?.index);
  // the number stands apart from the lead-in, as it is written back. A number before it may make it the second
  // part of a quantity, or one end of a range.
  if (!match || !amount || amount.word || !head.endsWith(' ') || numbersIn(head).length > 0) {
    return null;
  }
  const { value, atLeast, unit } = amount;
  const period = periodAfter(stated.period, line, match);
  return { lead: head.trimEnd(), value, atLeast, unit, what: match[2], period };
}

const SHAPES = { change, from_to: range, count };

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

// Whether no mark of a wording may have lost its partner where the line was cut. All it may hold of the marks
// that come in pairs are round brackets that close and an apostrophe after a letter.
export function uncut(wording: string): boolean {
  let depth = 0;
  for (const mark of wording) {
    depth += mark === '(' ? 1 : mark === ')' ? -1 : 0;
    if (depth < 0) {
      return false;
    }
  }
  const others = wording.replace(/(?<=[\p{L}\p{M}])['’]|[()]/gu, '');
  return depth === 0 && !/[\p{Ps}\p{Pe}\p{Quotation_Mark}]/u.test(others);
}

export function resultOf(stated: StatedResult, text: string): Metric | null {
  const line = oneSpace(text);
  const parts = SHAPES[stated.type](stated, line);
  if (!parts) {
    return null;
  }
  const { data } = Metric.safeParse({ id: randomUUID(), type: stated.type, ...parts });
  return data && !saysMore(stated, data) && wordingsOf(data).every(uncut) ? data : null;
}
