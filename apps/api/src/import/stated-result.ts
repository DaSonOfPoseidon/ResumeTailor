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
// ("7-figure"), a ratio ("24/7"), the other end of a range, or a currency that isn't read here
const CURRENCIES_UNREAD =
  '[₹¥₩₽₺₪₫₱₴฿]|(?<!\\p{L})(?:chf|inr|aud|jpy|cny|nzd|sek|nok|dkk|sgd|hkd|zar|brl|mxn)(?!\\p{L})';
const PIECE_BEFORE = new RegExp(
  `(?:[\\p{L}.,]|\\d%? ?[-–—] ?|\\d[+/:]|(?:${CURRENCIES_UNREAD}) ?)$`,
  'iu',
);
const PIECE_AFTER = new RegExp(
  `^(?:%?(?: ?(?:[-–—] ?|\\+)[$€£]?\\d|-\\p{L}|[/:]\\d)| ?(?:${CURRENCIES_UNREAD}))`,
  'iu',
);
// a word after a number that multiplies it, which what is kept must therefore say too
const SCALE_AFTER =
  /^ ((?:hundred|thousand|million|billion|trillion|dozen)s?|k|mm?|bn?)(?![\p{L}\d&-])/iu;
// words after a number that make it inexact, such as "30% or more"
const INEXACT_AFTER =
  /^(?:%|x)?(?:(?: ?\p{L}+)? or (?:more|so|less|fewer|better|higher|lower)\b|(?: ?(?:percent|times))? ?(?:on average|-?ish)\b)/iu;
// what belongs to a number in a line: letters glued to it or a unit mark, with a "+" on either side of them
const AFTER = /^( ?\+)?(\p{L}+| ?(?:%|percent\b|times\b|usd\b|eur\b|gbp\b|[$€£]))?( ?\+)?/iu;
// the "+" after a word unit, as in "40 hours+", which is not the one of a name such as "C++"
const WORD_PLUS = /^ \p{L}+\+(?![+\p{L}\d])/u;

// The words before an amount are read by these lists alone. Hedges make it inexact.
const HEDGES = [
  'about|around|approximately|approx|circa|estimated|est|roughly|some|nearly|almost|virtually|practically',
  'typically|potentially|projected|expected|average|average of|over|under|above|below|beyond|past|within',
  'near|close to|shy of|north of|excess of|upwards? of|than|least|most|up to|as much as|as many as',
  'as high as|as little as|as low as|between|between \\S+ and',
].join('|');
const HEDGE = new RegExp(`(?:(?:^| )(?:${HEDGES})(?: (?:a|an|the))?|[~±])$`, 'i');
// the words that don't say what a count is of, so its lead-in goes back past them
const FILLER = new RegExp(`(?:^| )(?:a|an|the|more|less|up|to|at|${HEDGES})$`, 'i');
// words that may stand between a word such as "to" and the number that it is about
const ONLY =
  '(?: (?:a|an|the|just|only|mere|barely|merely|simply|low of|high of|level of|total of|rate of))*';
const NOUNS =
  'reduction|increase|decrease|cut|drop|decline|gain|rise|growth|improvement|boost|saving';
// a value that was reached, and no amount of change, unless a word such as "reduction" or "faster" follows
const REACHED = new RegExp(
  `(?:(?:^| )(?:to|at|from|reach(?:es|ed|ing)?|achiev(?:e|ed|es|ing)|hit(?:s|ting)?|attain(?:s|ed|ing)?|(?<!(?:${NOUNS})s? )of)${ONLY}|→)$`,
  'i',
);
const CHANGE_AFTER = new RegExp(
  `^(?:%|x| ?percent| times)?[ -](?:${NOUNS}|faster|slower|more|less|fewer|higher|lower|better)`,
  'i',
);
// how a line says that a number is what a range went to
const WENT_TO = new RegExp(`(?:(?:^| )to${ONLY}|→)$`, 'i');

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
    return [{ head, after, marks, atLeast, scale }];
  });
}

// the words of a text, with arrows as "→" and the signs that hedge a number as "~"
const wordsOf = (text: string) =>
  text
    .replace(/->|=>/g, ' → ')
    .replace(/[<>≈≤≥]/g, '~')
    .split(/\s+/)
    .map(bare)
    .filter(Boolean);
// the last words before a number, which the patterns above are tried on
const lastWords = (head: string) => wordsOf(head.slice(-60)).join(' ');

// The words before a count's number, back to the first that says something, or '' when the line has none
function leadIn(head: string): string {
  const words = wordsOf(head);
  let end = words.length;
  // a few words at a time, so that a long line takes no time
  let filler = FILLER.exec(words.slice(-3).join(' '));
  while (filler && end > 0) {
    end -= filler[0].trim().split(' ').length;
    filler = FILLER.exec(words.slice(Math.max(0, end - 3), end).join(' '));
  }
  const lead = end > 0 ? words.slice(end - 1) : [];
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
      ({ after, marks, scale }) =>
        !INEXACT_AFTER.test(after) &&
        marks.every((mark) => unit !== null && written(mark) === written(unit)) &&
        (scale === '' || [what, unit ?? ''].some((kept) => fold(kept).split(' ')[0] === scale)),
    ),
  );
  const found = fitting.flat();
  const stands = numbersOf(line);
  if (
    fitting.some((all) => all.length === 0) ||
    (unit !== null && isMark(unit) && found.every(({ marks }) => marks.length === 0)) ||
    !numbersOf(`${subject} ${what} ${period}`).every((number) => stands.includes(number)) ||
    // a count keeps a hedge in its lead-in, and the other kinds would lose it
    (type !== 'count' && found.some(({ head }) => HEDGE.test(lastWords(head)))) ||
    (type === 'change' &&
      found.some(
        ({ head, after }) => REACHED.test(lastWords(head)) && !CHANGE_AFTER.test(after),
      )) ||
    // without it the two may be swapped, or be no range at all
    (range && !fitting[1]!.some(({ head }) => WENT_TO.test(lastWords(head))))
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
