import type { Metric } from '@resumetailor/shared';
import { findWhole, lowered, tidy } from '../common/words.js';

// Finds the amounts that an English text states. Offsets are into tidy(text).
export type Amount = {
  // the amount with its sign, currency and unit
  start: number;
  end: number;
  // the number alone
  from: number;
  to: number;
  text: string;
  value: number;
  // "percent", "times", "usd", "ms", "year"..., or null for a plain count
  unit: string | null;
  // the k, M or "thousand" that is already part of the value
  scale: number;
  sign: 1 | -1 | null;
  // said by the word itself: "doubled", "halved"
  direction: 'increase' | 'decrease' | null;
  // "thousands of"
  atLeast: boolean;
  // set for a calendar year or date: its first and last month, counted as year * 12 + month
  // `opens` is the first month of the time that this date ends: "2019" in "2012-2019"
  date: { from: number; to: number; ongoing?: true; opens?: number } | null;
};

const UNIT_NAMES: [RegExp, string][] = [
  [/^(?:%|percent|per cent|pct|percentage)$/, 'percent'],
  [/^(?:percentage[ -]points?|points?|pp)$/, 'points'],
  [/^(?:x|×|times|fold)$/, 'times'],
  [/^(?:\$|usd|us dollars?|dollars?)$/, 'usd'],
  [/^(?:€|eur|euros?)$/, 'eur'],
  [/^(?:£|gbp|pounds?)$/, 'gbp'],
  [/^(?:¥|jpy|yen)$/, 'jpy'],
  [/^(?:ms|milliseconds?)$/, 'ms'],
  [/^(?:s|secs?|seconds?)$/, 's'],
  [/^(?:mins?|minutes?)$/, 'min'],
  [/^(?:h|hrs?|hours?)$/, 'h'],
  [/^days?$/, 'day'],
  [/^weeks?$/, 'week'],
  [/^months?$/, 'month'],
  [/^(?:yrs?|years?)$/, 'year'],
  [/^kb$/, 'kb'],
  [/^mb$/, 'mb'],
  [/^gb$/, 'gb'],
  [/^tb$/, 'tb'],
  [/^pb$/, 'pb'],
];
const unitName = (word: string) => UNIT_NAMES.find(([pattern]) => pattern.test(word))?.[1];
// units that have to be written: a plain number can't stand for them
const WRITTEN = new Set(UNIT_NAMES.map(([, name]) => name));

// Maps, as these are looked up by words of the text: "constructor" is no number
const SCALES = new Map(
  Object.entries({
    k: 1e3,
    m: 1e6,
    b: 1e9,
    bn: 1e9,
    dozen: 12,
    hundred: 100,
    thousand: 1e3,
    million: 1e6,
    billion: 1e9,
    trillion: 1e12,
  }),
);
const NUMBER_WORDS = new Map(
  [
    'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen',
    'sixteen seventeen eighteen nineteen',
  ]
    .join(' ')
    .split(' ')
    .map((word, index): [string, number] => [word, index + 1]),
);
'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').forEach((word, index) => {
  NUMBER_WORDS.set(word, (index + 2) * 10);
});

type Change = Pick<Amount, 'value' | 'unit' | 'direction'>;
const MULTIPLIERS: [RegExp, Change][] = [
  [
    // "doubled down" bets and "doubles as" serves twice, but neither multiplies
    /\b(?:double[ds]|doubling)\b(?! (?:down|as)\b)/g,
    { value: 2, unit: 'times', direction: 'increase' },
  ],
  [
    // "double-check", "double opt-in" and "double booking" multiply nothing
    /\bdouble\b(?!-| (?:check(?:s|ed|ing)?|click(?:ed|ing)?|opt[- ]?in|down|entry|sided|blind|booking|counting|spend(?:ing)?|submission|submit|tap|precision|sign[- ]?off|buffer(?:ing|ed)?|encod(?:ing|ed)|encrypt\w*|digits?)\b)/g,
    { value: 2, unit: 'times', direction: 'increase' },
  ],
  [
    /\b(?:triple[ds]|tripling|triple(?!-| (?:check(?:s|ed|ing)?|entry|digits?)\b))\b/g,
    { value: 3, unit: 'times', direction: 'increase' },
  ],
  [/\bquadrupl(?:e[ds]?|ing)\b/g, { value: 4, unit: 'times', direction: 'increase' }],
  [/\bhalv(?:e[ds]?|ing)\b/g, { value: 50, unit: 'percent', direction: 'decrease' }],
  [/\bthrice\b/g, { value: 3, unit: 'times', direction: null }],
  [/\ban order of magnitude\b/g, { value: 10, unit: 'times', direction: null }],
  [/\borders of magnitude\b/g, { value: 100, unit: 'times', direction: null }],
  [/\btwice\b/g, { value: 2, unit: 'times', direction: null }],
  [/\b(?:a|one) decade\b/g, { value: 10, unit: 'year', direction: null }],
  [/\bdecades\b/g, { value: 20, unit: 'year', direction: null }],
  [/\b(?:single|double|triple)[- ]digits?\b/g, { value: NaN, unit: null, direction: null }],
];

// digits that are part of an everyday term
const COMMON = new Set(
  'b2b b2c d2c p2p 2d 3d x86 x64 i18n l10n a11y p50 p75 p90 p95 p99'.split(' '),
);

const MONTHS = [
  'jan(?:uary)?',
  'feb(?:ruary)?',
  'mar(?:ch)?',
  'apr(?:il)?',
  'may',
  'june?',
  'july?',
  'aug(?:ust)?',
  'sep(?:t(?:ember)?)?',
  'oct(?:ober)?',
  'nov(?:ember)?',
  'dec(?:ember)?',
];
const MONTH = `(?:${MONTHS.join('|')})`;
// the month before a year, and the first one of "Jan-Jun 2021"
const MONTH_BEFORE = new RegExp(
  `(?:\\b(${MONTH})\\.? ?(?:-|to|and|through|until) ?)?\\b(${MONTH})\\.?,? (?:\\d{1,2}(?:st|nd|rd|th)?,? )?$`,
);
const THIRD_BEFORE = /\b(early|mid|late|(?:start|beginning|end) of)[ -](?:the )?$/;
// the date is said to go on: "since early 2019", "2019 to the present"
const SINCE = /\bsince\b[^.;]{0,24}$/;
const UNTIL_NOW =
  /^ ?(?:(?:-|to|until|till|through|thru|up to|up until|and) ?(?:the |this )?(?:present|now|date|today|day|ongoing|continuing|counting|current(?:ly)?)\b|onwards?\b|on(?= *(?:$|[,.;)])))/;
// what stands between the two ends of a time
const UP_TO = new RegExp(
  `^ ?(-|to|through|thru|until|till|and) ?(?:(?:${MONTH}|q[1-4]|h[12]|early|mid|late)\\.? )?$`,
);
const DAY_AFTER_MONTH = new RegExp(`\\b${MONTH}\\.? $`);
const monthIndex = (name: string) =>
  MONTHS.findIndex((pattern) => new RegExp(`^${pattern}$`).test(name));

const YEAR_CUE =
  /(?:\b(?:in|since|during|from|until|till|through|by|between|early|late|mid|spring|summer|fall|autumn|winter|the|(?:class|end|start|beginning|spring|summer|fall|winter) of)[ -]|\b(?:q[1-4]|h[12]) |')$/;
// "2000 users" counts something
const COUNTED =
  /^ (?:of\b|(?:(?!(?:as|at|with|for|to|and|across|by|on|from|while|after|before|of|in|is|was)\b)(?![a-z]+ed\b)[a-z]+ )?(?!(?:as|its|this|across|is|was|plus|towards|onwards)\b)[a-z]{2,}s\b)/;

const match = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

const ORDINAL = /(?:st|nd|rd|th)(?![a-z0-9])/y;
const PLUS = /\+/y;
const SHORT_SCALE = /(k|m|bn|b)(?![a-z0-9])/y;
// "$5 M" and "2 B", but not the "M" of "5 M&A deals" or the "B" of "3 B-trees"
const SPACED_SCALE = / (m|bn|b)(?![a-z0-9]|[-&'][a-z])/y;
const LONG_SCALE = /[ -]?(hundred|thousand|million|billion|trillion|dozen)(?![a-z])/y;
const SUFFIXES = [
  / (mm|mn|mil|mio|tn|grand|lakh|crore|k)(?![a-z0-9])/y,
  / ?(%)|[ -]?(percent|per cent|pct)(?![a-z])/y,
  /[ -]?(percentage[ -]points?|points?|pp)(?![a-z])/y,
  / ?([x×])(?![a-z0-9])|[ -]?(times|fold)(?![a-z])/y,
  / ?(usd|eur|gbp|dollars?|euros?|pounds?)(?![a-z])/y,
  /[ -]?(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|hours?|hrs?|h|days?|weeks?|months?|years?|yrs?|kb|mb|gb|tb|pb)(?![a-z0-9])/y,
];

// The scale and the unit that follow a number
function readSuffix(lower: string, at: number) {
  let end = at;
  let scale = 1;
  const skipPlus = () => {
    end += match(PLUS, lower, end) ? 1 : 0;
  };
  skipPlus();
  for (let parts = 0; parts < 3; parts += 1) {
    const found =
      (parts === 0 && (match(SHORT_SCALE, lower, end) || match(SPACED_SCALE, lower, end))) ||
      match(LONG_SCALE, lower, end);
    if (!found) {
      break;
    }
    scale *= SCALES.get(found[1]!)!;
    end += found[0].length;
  }
  skipPlus();
  for (const pattern of SUFFIXES) {
    const found = match(pattern, lower, end);
    if (found) {
      const word = found.slice(1).find((group) => group !== undefined)!;
      return { end: end + found[0].length, scale, unit: unitName(word) ?? word };
    }
  }
  return { end, scale, unit: null };
}

// A word without the punctuation around it. Only ever called on short pieces.
const bare = (word: string) =>
  word.replace(/^[^\p{L}\p{N}$€£+#-]+/u, '').replace(/[^\p{L}\p{N}%+#]+$/u, '');

// capitalised words that stand before a count, and are no part of a name
const BEFORE_COUNT =
  /(?:ed|ing)$|^(?:about|all|almost|another|around|first|just|last|nearly|next|only|over|top)$/;

// The words with digits that the evidence has, and the pairs of its sentences such as "Office 365". In a
// sentence, "Managed 5" is a count: a pair needs a capitalised word that doesn't open the sentence and isn't a
// verb. A name of the record or of a skill is matched whole, by wholeNames.
function namesOf(names: readonly string[], texts: readonly string[]) {
  const words = new Set<string>();
  const sentenceWords = new Set<string>();
  const pairs = new Set<string>();
  const sources = [
    ...names.map((source) => ({ source, sentence: false })),
    ...texts.map((source) => ({ source, sentence: true })),
  ];
  for (const { source, sentence } of sources) {
    const written = tidy(source).split(' ');
    const parts = written.map((part) => (part.length > 60 ? '' : bare(lowered(part))));
    parts.forEach((part, index) => {
      (sentence ? sentenceWords : words).add(part);
      const previous = written[index - 1];
      if (previous === undefined || !sentence) {
        return;
      }
      const named =
        /^\p{Lu}/u.test(previous) &&
        !BEFORE_COUNT.test(parts[index - 1]!) &&
        index > 1 &&
        !/[.!?;:]$/.test(written[index - 2]!);
      if (named) {
        pairs.add(`${parts[index - 1]} ${part}`);
      }
    });
  }
  return { words, sentenceWords, pairs };
}

// The places of the text where a whole name of several words stands, such as "Office 365" or "Two Sigma". A
// name of one word could be any count.
function wholeNames(lower: string, names: readonly string[]): Uint8Array {
  const covered = new Uint8Array(lower.length);
  for (const name of names.map((name) => lowered(tidy(name))).filter((name) => /[ -]/.test(name))) {
    for (const start of findWhole(lower, name)) {
      covered.fill(1, start, start + name.length);
    }
  }
  return covered;
}

// the word around a position, at most 40 characters to each side; "S3:40%" is two
function wordAt(text: string, from: number, to: number) {
  let start = from;
  while (start > 0 && from - start < 40 && !/[ :]/.test(text[start - 1]!)) {
    start -= 1;
  }
  let end = to;
  while (end < text.length && end - to < 40 && !/[ :]/.test(text[end]!)) {
    end += 1;
  }
  return { start, end };
}

const shown = (text: string, start: number, end: number) =>
  text.slice(start, Math.min(end, start + 100));

const plain = {
  sign: null,
  direction: null,
  atLeast: false,
  date: null,
} as const;

function digitAmounts(
  text: string,
  lower: string,
  known: readonly string[],
  texts: readonly string[],
  whole: Uint8Array,
): Amount[] {
  const names = namesOf(known, texts);
  const found: Amount[] = [];
  let done = 0;

  // the positions that a range shows to be years
  const years = new Set<number>();
  const addDate = (start: number, end: number, from: number, to: number) => {
    found.push({
      ...plain,
      start,
      end,
      from: start,
      to: end,
      text: shown(text, start, end),
      value: Math.floor(from / 12),
      unit: null,
      scale: 1,
      date: { from, to },
    });
    done = end;
  };

  // ".5" is a half, but the dot of "v.5" or of "...5" is no decimal point
  for (const number of lower.matchAll(/(?:(?<![\p{L}\p{N}.])\.)?\d+(?:[.,]\d+)*/gu)) {
    const at = number.index;
    let to = at + number[0].length;
    if (at < done) {
      continue;
    }
    const before = lower.slice(Math.max(0, at - 30), at);

    const yearMonth = match(/((?:19|20)\d{2})-(0[1-9]|1[0-2])(?:-\d{2})?(?![\d%a-z])/y, lower, at);
    const monthYear = match(/(0?[1-9]|1[0-2])\/((?:19|20)\d{2})(?![\d%a-z])/y, lower, at);
    if (yearMonth || monthYear) {
      const [year, month] = yearMonth
        ? [yearMonth[1], yearMonth[2]]
        : [monthYear![2], monthYear![1]];
      const index = Number(year) * 12 + Number(month) - 1;
      addDate(at, at + (yearMonth ?? monthYear)![0].length, index, index);
      continue;
    }

    const currency = /(?:([$€£¥])|\b(usd|eur|gbp) )$/.exec(before);
    const range = match(
      /((?:19|20)\d{2})( ?- ?)((?:19|20)\d{2}|present(?![a-z]))(?![\d%+a-z])/y,
      lower,
      at,
    );
    if (range && !currency && !COUNTED.test(lower.slice(at + range[0].length).slice(0, 30))) {
      years.add(at);
      if (range[3] !== 'present') {
        years.add(at + 4 + range[2]!.length);
      }
    }

    // "Q3" and "H1" name a part of a year
    if (/(?:^|[^a-z])[qh]$/.test(before) && /^[1-4]$/.test(number[0])) {
      continue;
    }
    // the day in "March 3, 2021"
    if (
      /^\d{1,2}$/.test(number[0]) &&
      DAY_AFTER_MONTH.test(before) &&
      /^(?:st|nd|rd|th)?,? (?:19|20)\d\d(?!\d)/.test(lower.slice(to, to + 12))
    ) {
      continue;
    }

    // "1:1" is a meeting
    if (match(/1:1(?![\d:])/y, lower, at)) {
      done = at + 3;
      continue;
    }
    const fraction = match(/\/\d+/y, lower, to);
    to += fraction?.[0].length ?? 0;
    if (!fraction && match(ORDINAL, lower, to)) {
      continue;
    }
    const decade = /^\d{3}0$/.test(number[0]) && /^'?s(?![a-z])/.test(lower.slice(to, to + 3));
    const suffix = decade ? { end: to + 2, scale: 1, unit: null } : readSuffix(lower, to);
    const times = suffix.unit === null && /(?:^|[ (])x$/.test(before);
    const signed = years.has(at)
      ? null
      : /(?:^|[ ([~/])([+-])$/.exec(before.slice(0, before.length - (currency?.[0].length ?? 0)));

    // digits inside a name: "S3", "COVID-19", "3D", "7-Eleven", "24/7", "Office 365"
    const word = wordAt(lower, at, to);
    const name = bare(lower.slice(word.start, word.end));
    const letters = suffix.end === to ? /^\p{L}+/u.exec(lower.slice(to, to + 12))?.[0] : undefined;
    const glued =
      (!currency && !times && /\p{L}-?$/u.test(before)) ||
      letters !== undefined ||
      /^-\p{Lu}/u.test(text.slice(to, to + 2)) ||
      fraction !== null;
    // a sentence makes a name of letters and digits, but not of "5-Person" or "1/3"
    const stated =
      names.words.has(name) ||
      (names.sentenceWords.has(name) &&
        (name === '24/7' || (!fraction && !/^-\p{Lu}/u.test(text.slice(to, to + 2)))));
    // "S3/EC2" names two
    const slash = lower.slice(to, word.end).indexOf('/');
    const piece = bare(
      lower.slice(
        word.start + lower.slice(word.start, at).lastIndexOf('/') + 1,
        slash < 0 ? word.end : to + slash,
      ),
    );
    if (glued && (stated || COMMON.has(name) || names.words.has(piece) || COMMON.has(piece))) {
      done = to;
      continue;
    }
    const previous = bare(
      text
        .slice(Math.max(0, word.start - 41), Math.max(0, word.start - 1))
        .split(' ')
        .at(-1)!,
    );
    if (
      !currency &&
      !signed &&
      suffix.end === to &&
      (whole[at] === 1 ||
        (/^\p{Lu}/u.test(previous) && names.pairs.has(`${lowered(previous)} ${name}`)))
    ) {
      done = to;
      continue;
    }

    const start = at - (currency?.[0].length ?? 0) - (signed ? 1 : 0) - (times ? 1 : 0);
    const wellFormed =
      !fraction && /^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/.test(number[0]);

    if (
      wellFormed &&
      /^(?:19|20)\d{2}$/.test(number[0]) &&
      !currency &&
      !signed &&
      (decade || (suffix.end === to && letters === undefined))
    ) {
      const year = Number(number[0]) * 12;
      const after = lower.slice(to, to + 30);
      const month = MONTH_BEFORE.exec(before);
      // "Q3", or "Q1-Q3"
      const part = /\b(?:([qh])([1-4]) ?(?:-|to|and) ?)?([qh])([1-4]) $/.exec(before);
      const third = THIRD_BEFORE.exec(before)?.[1];
      const earlier = found.at(-1);
      const previousDate = earlier?.date && earlier.end >= at - 24;
      const joint = previousDate ? UP_TO.exec(lower.slice(earlier.end, at))?.[1] : undefined;
      // "in 2012 and 2019" are two points, "between 2012 and 2019" is all of it
      const opens =
        joint !== undefined &&
        (joint !== 'and' ||
          /\bbetween [^.;]{0,20}$/.test(
            lower.slice(Math.max(0, earlier!.start - 30), earlier!.start),
          ))
          ? earlier!.date!.from
          : undefined;
      const cued =
        decade ||
        month !== null ||
        years.has(at) ||
        UNTIL_NOW.test(after) ||
        /\bfy ?$/.test(before) ||
        YEAR_CUE.test(before) ||
        third !== undefined ||
        joint !== undefined ||
        (/[(,] ?$/.test(before) && /^ ?(?:$|[).;,:])/.test(after)) ||
        (at === 0 && /^ ?(?:$|[:-])/.test(after));
      // nothing is counted after a month or a quarter
      if (cued && (month || part || !COUNTED.test(after))) {
        // each end of "March and June" or "Q1-Q3" is a date of its own
        if (month) {
          for (const name of [month[1], month[2]!]) {
            if (name) {
              const index = year + monthIndex(name);
              addDate(at, to, index, index);
            }
          }
        } else if (part) {
          for (const [letter, count] of [part.slice(1, 3), part.slice(3, 5)]) {
            if (letter) {
              const size = letter === 'q' ? 3 : 6;
              const first = year + (Number(count) - 1) * size;
              addDate(at, to, first, first + size - 1);
            }
          }
        } else if (third) {
          // Jan-Apr, May-Aug or Sep-Dec
          const first = year + (third === 'mid' ? 4 : /^(?:late|end)/.test(third) ? 8 : 0);
          addDate(at, to, first, first + 3);
        } else {
          addDate(at, decade ? suffix.end : to, year, year + (decade ? 119 : 11));
        }
        if (opens !== undefined) {
          found.at(-1)!.date!.opens = opens;
        }
        continue;
      }
    }

    const value = wellFormed ? Number(number[0].replaceAll(',', '')) * suffix.scale : NaN;
    const paid = currency ? unitName((currency[1] ?? currency[2])!)! : undefined;
    // "$5MM" is neither 5 dollars nor anything else that is known
    const unit = letters ? `${paid ?? ''}${letters}` : (paid ?? (times ? 'times' : suffix.unit));
    const end = suffix.end + (letters?.length ?? 0);
    done = to;
    found.push({
      ...plain,
      start,
      end,
      from: at,
      to,
      text: shown(text, start, end),
      value,
      unit,
      scale: suffix.scale,
      sign: signed ? (signed[1] === '+' ? 1 : -1) : null,
    });
  }
  for (const { date, start, end } of found) {
    if (
      date &&
      (SINCE.test(lower.slice(Math.max(0, start - 30), start)) ||
        UNTIL_NOW.test(lower.slice(end, end + 24)))
    ) {
      date.ongoing = true;
    }
  }
  return found;
}

// "a second team" is no second
const ONE_UNIT =
  /(?<=\b(?:in|within|under|to|than|from|by|just|half|about|over|nearly|almost|around|roughly|approximately|only|much as) )(?:a|an) (?:single )?(second(?! [a-z])|minute|hour|day|week|month|year)(?![a-z-])/g;

const DENOMINATOR = /^(?:half|halves|thirds?|quarters?|fifths?|sixths?|eighths?|tenths?)$/;

// what "a third" follows where it is a part: "by more than a third"
const FRACTION_LEAD =
  /\b(?:by|to|than|nearly|almost|over|about|around|roughly|approximately|just|under|some|much as) $/;

// Whether "a quarter" or "one-third" states a part of something: "a third party" doesn't
function isFraction(lower: string, numerator: string, from: number, end: number): boolean {
  const after = lower.slice(end, end + 20);
  // "a quarter of a million" is read as a number
  if (/^(?:-\p{L}| party)|^ of (?:a |an )?(?:hundred|thousand|million|billion)/u.test(after)) {
    return false;
  }
  if (numerator !== 'a' && numerator !== 'an') {
    return NUMBER_WORDS.has(numerator);
  }
  const before = lower.slice(Math.max(0, from - 16), from);
  return FRACTION_LEAD.test(before) || /^ of\b/.test(after);
}

function wordAmounts(
  text: string,
  lower: string,
  digits: readonly Amount[],
  whole: Uint8Array,
): Amount[] {
  const found: Amount[] = [];
  const add = (from: number, to: number, change: Change, part: Partial<Amount> = {}) => {
    const end = part.end ?? to;
    found.push({
      ...plain,
      scale: 1,
      ...change,
      ...part,
      start: from,
      end,
      from,
      to,
      text: shown(text, from, end),
    });
  };

  for (const [pattern, change] of MULTIPLIERS) {
    for (const word of lower.matchAll(pattern)) {
      add(word.index, word.index + word[0].length, change);
    }
  }

  // "half" is half wherever it stands: "by more than half". "half a million" and "half an hour" are read as
  // the number after it, and "the second half" is a time.
  for (const half of lower.matchAll(/\bhalf(?!-| (?:a|an|million|billion|marathon)\b)/g)) {
    const lead = lower.slice(Math.max(0, half.index - 10), half.index);
    if (!/\b(?:first|second|other|latter|former|back|front|a|one) $/.test(lead)) {
      const inHalf =
        /\bin $/.test(lead) && !/^ of\b/.test(lower.slice(half.index + 4, half.index + 8));
      add(half.index, half.index + 4, {
        value: 50,
        unit: 'percent',
        direction: inHalf ? 'decrease' : null,
      });
    }
  }

  // "within an hour", "in half a second"
  for (const one of lower.matchAll(ONE_UNIT)) {
    const half = /\bhalf $/.test(lower.slice(Math.max(0, one.index - 5), one.index));
    add(one.index, one.index + one[0].length, {
      value: half ? 0.5 : 1,
      unit: unitName(one[1]!)!,
      direction: null,
    });
  }

  const words = [...lower.matchAll(/[a-z]+/g)];
  const scaleOf = (word: string) =>
    word.length > 2 ? SCALES.get(word.endsWith('s') ? word.slice(0, -1) : word) : undefined;
  const isNumber = (word: string) => NUMBER_WORDS.has(word) || scaleOf(word) !== undefined;
  const gap = (index: number) =>
    lower.slice(words[index]!.index + words[index]![0].length, words[index + 1]?.index);

  let passed = 0;
  for (let index = 0; index < words.length; index += 1) {
    const first = words[index]![0];
    const from = words[index]!.index;
    while (passed < digits.length && digits[passed]!.end <= from) {
      passed += 1;
    }
    // "3 million" is read with its digits, and the "Eleven" of "7-Eleven" is a name
    if (
      (digits[passed] && digits[passed]!.start <= from) ||
      /\d-$/.test(lower.slice(from - 2, from))
    ) {
      continue;
    }
    // "Two Sigma" and "Seven-Eleven" count nothing
    if (whole[from] === 1) {
      continue;
    }
    const fold = /^([a-z]+)fold$/.exec(first);
    if (fold && isNumber(fold[1]!)) {
      const value = NUMBER_WORDS.get(fold[1]!) ?? scaleOf(fold[1]!)!;
      add(from, from + first.length, { value, unit: 'times', direction: null });
      continue;
    }
    const next = words[index + 1]?.[0] ?? '';
    if (DENOMINATOR.test(next) && (gap(index) === ' ' || gap(index) === '-')) {
      const end = words[index + 1]!.index + next.length;
      // a fraction matches no metric, and is put right by writing the number
      if (isFraction(lower, first, from, end)) {
        add(from, end, { value: NaN, unit: null, direction: null });
        index += 1;
        continue;
      }
    }
    if (first === 'zero') {
      // "to zero" is a result, "zero-downtime" and "zero trust" are names
      if (
        /\b(?:to|at|reach(?:ed|es|ing)?|hit(?:ting)?) $/.test(
          lower.slice(Math.max(0, from - 10), from),
        ) &&
        !/^(?:-| trust\b)/.test(lower.slice(from + 4, from + 11))
      ) {
        const suffix = readSuffix(lower, from + 4);
        add(from, from + 4, { value: 0, unit: suffix.unit, direction: null }, { end: suffix.end });
      }
      continue;
    }
    // "tens of thousands"
    const many = first === 'tens' ? 10 : first === 'hundreds' ? 100 : 0;
    const of = many && next === 'of' ? scaleOf(words[index + 2]?.[0] ?? '') : undefined;
    if (of) {
      const last = words[index + 2]!;
      add(
        from,
        last.index + last[0].length,
        { value: many * of, unit: null, direction: null },
        {
          atLeast: true,
        },
      );
      index += 2;
      continue;
    }
    const article = (first === 'a' || first === 'an') && gap(index) === ' ' && scaleOf(next);
    if (!article && !isNumber(first)) {
      continue;
    }

    let total = 0;
    let current = 0;
    let atLeast = false;
    let last = article ? index + 1 : index;
    for (let at = last; at < words.length; at += 1) {
      const word = words[at]![0];
      if (word === 'and' && at > index) {
        continue;
      }
      const scale = scaleOf(word);
      if (scale === undefined) {
        current += NUMBER_WORDS.get(word)!;
      } else if (scale < 1000) {
        current = (current || 1) * scale;
      } else {
        total += (current || 1) * scale;
        current = 0;
      }
      atLeast ||= scale !== undefined && word.endsWith('s');
      last = at;
      const following = words[at + 1]?.[0] ?? '';
      const joined = gap(at) === ' ' || gap(at) === '-';
      const and = following === 'and' && scale !== undefined && isNumber(words[at + 2]?.[0] ?? '');
      if (!joined || !(isNumber(following) || and)) {
        break;
      }
    }
    const to = words[last]!.index + words[last]![0].length;
    // "one of" counts nothing, "one hour" does
    const alone = last === index && first === 'one' && readSuffix(lower, to).unit === null;
    // "two-factor", "three-tier"
    const term = /^-(?:factor|way|tier|phase|sided|dimensional|step|stage|layer)(?![a-z])/.test(
      lower.slice(to, to + 14),
    );
    index = last;
    if (alone || term) {
      continue;
    }
    const suffix = readSuffix(lower, to);
    // "half a million", "a quarter of a million"
    const lead = lower.slice(Math.max(0, from - 20), from);
    const part = /\bhalf $/.test(lead)
      ? 0.5
      : /\bquarter of $/.test(lead)
        ? 0.25
        : /\b(?:third|fifth|tenth) of $/.test(lead)
          ? NaN
          : 1;
    add(
      from,
      to,
      { value: (total + current) * suffix.scale * part, unit: suffix.unit, direction: null },
      { end: suffix.end, scale: suffix.scale, atLeast },
    );
  }
  return found;
}

// `names` are names as they stand, `texts` are sentences that may hold some
export function findAmounts(
  raw: string,
  names: readonly string[],
  texts: readonly string[] = [],
): Amount[] {
  const text = tidy(raw);
  const lower = lowered(text);
  const whole = wholeNames(lower, names);
  const digits = digitAmounts(text, lower, names, texts, whole);
  const amounts = [...digits, ...wordAmounts(text, lower, digits, whole)].sort(
    (a, b) => a.start - b.start,
  );
  // in "5-10%" and "$1-2M" the first number has the unit of the second
  for (let index = amounts.length - 2; index >= 0; index -= 1) {
    const first = amounts[index]!;
    const second = amounts[index + 1]!;
    if (
      !first.date &&
      !second.date &&
      second.start - first.end <= 3 &&
      /^ ?- ?$/.test(lower.slice(first.end, second.start))
    ) {
      first.unit ??= second.unit;
      if (first.scale === 1 && first.value <= second.value / second.scale) {
        first.value *= second.scale;
      }
    }
  }
  return amounts;
}

// A number word or a unit: it belongs to the amount, not to what was measured
export function isAmountWord(word: string): boolean {
  const single = word.length > 2 ? word.replace(/s$/, '') : word;
  return (
    /\p{N}/u.test(word) ||
    NUMBER_WORDS.has(word) ||
    SCALES.has(single) ||
    unitName(word) !== undefined
  );
}

// A metric's unit in the same words, and what "thousand users" multiplies its value by
function readUnit(written: string | null): { unit: string | null; scale: number } {
  let unit = written === null ? '' : lowered(tidy(written));
  const prefix = /^(thousand|million|billion|k|bn|m(?= (?:usd|eur|gbp)\b))(?: |$)/.exec(unit);
  unit = unit.slice(prefix?.[0].length ?? 0);
  return {
    unit: unit === '' ? null : (unitName(unit) ?? unit),
    scale: prefix ? SCALES.get(prefix[1]!)! : 1,
  };
}

// an endless string of digits is not equal to anything
const equal = (a: number, b: number) =>
  Number.isFinite(a) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

// Whether the value and the unit of an amount are those of the metric
export function matchesMetric(amount: Amount, metric: Metric): boolean {
  const { unit, scale } = readUnit(metric.unit);
  const change = metric.direction !== 'absolute';
  if (amount.date || (amount.direction !== null && amount.direction !== metric.direction)) {
    return false;
  }
  if (amount.sign !== null && change && (amount.sign === 1) !== (metric.direction === 'increase')) {
    return false;
  }
  const stated = change ? Math.abs(amount.value) : amount.value * (amount.sign ?? 1);
  const wanted = (change ? Math.abs(metric.value) : metric.value) * scale;
  const sameUnit =
    amount.unit === null ? unit === null || !WRITTEN.has(unit) : amount.unit === unit;
  if (sameUnit) {
    return amount.atLeast ? wanted >= 2 * stated : equal(stated, wanted);
  }
  // "doubled" is 2x is 100% more
  if (metric.direction === 'increase' && amount.unit === 'times' && unit === 'percent') {
    return equal((stated - 1) * 100, wanted);
  }
  if (metric.direction === 'increase' && amount.unit === 'percent' && unit === 'times') {
    return equal(stated / 100 + 1, wanted);
  }
  return amount.direction === 'decrease' && unit === 'times' && equal(wanted, 2);
}
