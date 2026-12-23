import { randomUUID } from 'node:crypto';
import { amountText, bare, Metric, numbersIn } from '@resumetailor/shared';
import type { StatedResult } from '../llm/tasks/import-resume.js';

// Turns a result as a model stated it into one that a fact keeps, reading what it can from the
// accomplishment's own line. A result that can't be placed without changing what is said is left out:
// nothing is guessed, and nothing is worded here.

// a number only in digits, with or without a comma at each thousand
const NUMBER = /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
// digits and the points and commas between them, so never a piece of a longer number
const DIGITS = /\d+(?:[.,]\d+)*/g;
const CURRENCY = '[$€£]|(?<!\\p{L})(?:usd|eur|gbp)';
// an amount as written: a currency may stand before the number, and a unit after it. A "+" directly after the
// number or the unit says "or more".
const AMOUNT = new RegExp(`^(${CURRENCY})? ?(\\d+(?:[.,]\\d+)*)(\\+)? ?(.*)$`, 'iu');
// a lone "k", "m" or "bn" scales the number, and is no unit
const UNIT = /^(%|[$€£]|(?!(k|mm?|bn?)$)\p{L}[\p{L} /.-]*)?$/iu;
const CURRENCY_BEFORE = new RegExp(`(${CURRENCY}) ?$`, 'iu');
// What makes a number a piece of something else: letters or a point glued to its front, a word joined to it
// ("7-figure"), a ratio ("24/7"), or the other end of a range
const PIECE_BEFORE = /(?:[\p{L}.,]|\d%? ?[-–—] ?|\d[+/:])$/u;
const PIECE_AFTER = /^%?(?: ?(?:[-–—] ?|\+)[$€£]?\d|-\p{L}|[/:]\d)/u;
// a word after a number that multiplies it, which what is kept must therefore say too
const SCALE_AFTER = /^ (hundred|thousand|million|billion|trillion|dozen)/i;
// what belongs to a number in a line: letters glued to it or a unit mark, with a "+" on either side of them
const AFTER = /^( ?\+)?(\p{L}+| ?(?:%|percent\b|times\b|usd\b|eur\b|gbp\b|[$€£]))?( ?\+)?/iu;
// the "+" after a word unit, as in "40 hours+", which is not the one of a name such as "C++"
const WORD_PLUS = /^ \p{L}+\+(?![+\p{L}\d])/u;

// the words that don't say what a number is of, and those of them that make it inexact
const HEDGES = 'about|around|approximately|over|under|nearly|almost|than|least|roughly|some|up to';
const SKIPPED = new Set(`a an the more less up to at ${HEDGES}`.split(/[ |]/));
const HEDGE = new RegExp(`(?:(?:^| )(?:${HEDGES})(?: (?:a|an|the))?|~)$`, 'i');

const fold = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

// a unit as a wording writes it, so that "percent" and "%" are one
const written = (unit: string) => amountText(0, unit);
// a percentage, a currency or a factor, which the line must show at its number
const isMark = (unit: string) => written(unit) !== `0 ${unit}`;

// the number and the unit of an amount such as "$250,000" or "50 minutes", or null when it is something else
function split(stated: string) {
  const text = stated.replace(/\s+/g, ' ').trim();
  const [, currency, digits = '', plus, tail = ''] = AMOUNT.exec(text) ?? [];
  const rest = plus === undefined && /\S\+$/.test(tail) ? tail.slice(0, -1) : tail;
  if (!NUMBER.test(digits) || !UNIT.test(rest) || (currency && rest)) {
    return null;
  }
  const number = Number(digits.replaceAll(',', ''));
  const atLeast = plus !== undefined || rest !== tail;
  return { number, atLeast, unit: currency ?? (rest || null) };
}

// Where a line states a number as a whole one, with the marks that belong to it there
function placesOf(line: string, value: number) {
  return [...line.matchAll(DIGITS)].flatMap(({ 0: digits, index }) => {
    if (!NUMBER.test(digits) || Number(digits.replaceAll(',', '')) !== value) {
      return [];
    }
    const before = line.slice(0, index);
    const after = line.slice(index + digits.length);
    const [sign = '', currency] = CURRENCY_BEFORE.exec(before.slice(-5)) ?? [];
    const head = before.slice(0, before.length - sign.length);
    // a piece of "S3", of ".5" or of "3-5" is not the number
    if (PIECE_BEFORE.test(head.slice(-5)) || PIECE_AFTER.test(after)) {
      return [];
    }
    const [, plus, suffix, plusAfter] = AFTER.exec(after)!;
    const marks = [currency, suffix?.trim()].filter((mark) => mark !== undefined);
    const atLeast = Boolean(plus ?? plusAfter) || WORD_PLUS.test(after);
    const scale = SCALE_AFTER.exec(after)?.[1]?.toLowerCase() ?? '';
    return [{ head, marks, atLeast, scale }];
  });
}

// the words of a text, with "<", ">" and "≈" kept as the hedge that "~" is
const wordsOf = (text: string) =>
  text.replace(/[<>≈]/g, '~').split(/\s+/).map(bare).filter(Boolean);

// The words before a count's number, back to the first that says something, or '' when the line has none
function leadIn(head: string): string {
  const words = wordsOf(head);
  const at = words.findLastIndex((word) => !SKIPPED.has(word.toLowerCase()));
  const lead = at < 0 ? [] : words.slice(at);
  // a "~" or a dash is no word, and would be lost or read as one
  return lead.every((word) => /\p{L}/u.test(word)) ? lead.join(' ') : '';
}

// every number that a text states, in digits or as a word. "100+" is another number than "100".
const STATED = /(\d+(?:[.,]\d+)*)(?: ?(?:%|percent\b)|x)?( ?\+)?/gi;
const numbersOf = (text: string) => [
  ...[...text.matchAll(STATED)].map(
    ([, digits, plus]) => `${digits!.replaceAll(',', '')}${plus ? '+' : ''}`,
  ),
  ...numbersIn(text)
    .filter((word) => !/\d/.test(word))
    .map(fold),
];

// the fields that each kind keeps
const USED: Record<Metric['type'], string[]> = {
  change: ['direction', 'subject', 'amount', 'period'],
  from_to: ['subject', 'from', 'to', 'period'],
  count: ['what', 'amount', 'period'],
};

// Whether a field that the kind doesn't use holds something else than a kept value, which might change what
// the rest says
function saysMore(stated: StatedResult, kept: Metric): boolean {
  const used = USED[kept.type];
  const values = Object.entries(stated).flatMap(([field, value]) =>
    used.includes(field) ? [fold(value)] : [],
  );
  if (kept.type === 'count') {
    values.push(fold(kept.what));
  }
  // a direction beside a range may only say what its two values show
  const shown = kept.type === 'from_to' && (kept.to < kept.from ? 'decrease' : 'increase');
  return Object.entries(stated).some(
    ([field, value]) =>
      field !== 'type' &&
      !used.includes(field) &&
      !['', ...values].includes(fold(value)) &&
      !(field === 'direction' && fold(value) === shown),
  );
}

export function resultOf(stated: StatedResult, line: string): Metric | null {
  const { type, subject, period } = stated;
  const range = type === 'from_to';
  const amounts = (range ? [stated.from, stated.to] : [stated.amount]).map(split);
  // only a count may be "or more"
  if (
    !amounts.every((amount) => amount !== null) ||
    (type !== 'count' && amounts.some((amount) => amount.atLeast))
  ) {
    return null;
  }
  // one side of a range may leave the unit to the other
  const units = amounts.flatMap(({ unit }) => (unit === null ? [] : [unit]));
  let unit: string | null = units[0] ?? null;
  if (units.some((other) => written(other) !== written(units[0]!))) {
    return null;
  }
  let what = stated.what;
  // the words after the number of a count are what was counted, and no unit
  if (type === 'count' && unit !== null && !isMark(unit)) {
    if (!['', fold(unit)].includes(fold(what))) {
      return null;
    }
    what = unit;
    unit = null;
  }

  const places = amounts.map(({ number, atLeast }) =>
    placesOf(line, number).filter((place) => place.atLeast === atLeast),
  );
  // a count's lead-in is read at its number, so the line may state that in one place only
  if (type === 'count' && places[0]!.length !== 1) {
    return null;
  }
  const fitting = places.map((all) =>
    all.filter(
      ({ marks, scale }) =>
        marks.every((mark) => unit !== null && written(mark) === written(unit)) &&
        [what, unit ?? ''].some((kept) => fold(kept).startsWith(scale)),
    ),
  );
  const found = fitting.flat();
  const stands = numbersOf(line);
  const before = found.map(({ head }) => wordsOf(head.slice(-40)).join(' '));
  if (
    fitting.some((all) => all.length === 0) ||
    (unit !== null && isMark(unit) && found.every(({ marks }) => marks.length === 0)) ||
    !numbersOf(`${subject} ${what} ${period}`).every((number) => stands.includes(number)) ||
    // a count keeps a hedge in its lead-in, and the other kinds would lose it
    (type !== 'count' && before.some((words) => HEDGE.test(words))) ||
    // "to 30%" says where something ended up, and not how much it changed
    (type === 'change' && before.some((words) => /(?:^| )to$/i.test(words)))
  ) {
    return null;
  }

  const [first, second] = amounts;
  const { data } = Metric.safeParse({
    id: randomUUID(),
    type,
    direction: stated.direction.trim(),
    subject,
    lead: type === 'count' ? leadIn(found[0]!.head) : '',
    what,
    by: first!.number,
    value: first!.number,
    atLeast: first!.atLeast,
    from: first!.number,
    to: second?.number,
    unit,
    period: period.trim() === '' ? null : period,
  });
  return data && !saysMore(stated, data) ? data : null;
}
