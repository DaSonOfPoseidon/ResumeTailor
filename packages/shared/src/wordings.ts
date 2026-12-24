import type { FactPayload, Metric } from './facts.js';

// The words that may state a result, written by code from its parts: a short, closed list. Nothing here reads
// or understands a sentence.

// The shortest digits that give the number back, without an exponent and with a comma at each thousand
function digitsOf(value: number): string {
  const [digits = '', exponent = '0'] = String(value).split('e');
  const [whole = '', fraction = ''] = digits.split('.');
  const all = whole + fraction;
  const point = whole.length + Number(exponent);
  if (point <= 0) {
    return `0.${'0'.repeat(-point)}${all}`;
  }
  const integer = all.slice(0, point).padEnd(point, '0');
  const rest = all.slice(point);
  const grouped = integer.replace(/\B(?=(\d{3})+$)/g, ',');
  return rest === '' ? grouped : `${grouped}.${rest}`;
}

const CURRENCIES = new Map([
  ['usd', '$'],
  ['$', '$'],
  ['eur', '€'],
  ['€', '€'],
  ['gbp', '£'],
  ['£', '£'],
]);

// One way to write an amount. Any other unit stays as the user typed it: nothing is made plural. The plus of
// "or more" stands where resumes write it: "90%+", "3x+", "$1,000+", "40+ hours".
export function amountText(value: number, unit: string | null, atLeast = false): string {
  const number = digitsOf(value);
  const plus = atLeast ? '+' : '';
  if (unit === null) {
    return `${number}${plus}`;
  }
  const known = unit.toLowerCase();
  const currency = CURRENCIES.get(known);
  if (currency !== undefined) {
    return `${currency}${number}${plus}`;
  }
  if (known === '%' || known === 'percent') {
    return `${number}%${plus}`;
  }
  return known === 'x' || known === 'times' ? `${number}x${plus}` : `${number}${plus} ${unit}`;
}

export const VERBS = {
  decrease: ['reduced', 'cut', 'lowered', 'reducing', 'cutting', 'lowering'],
  increase: ['increased', 'raised', 'grew', 'increasing', 'raising', 'growing'],
};

function withoutPeriod(metric: Metric): string[] {
  if (metric.type === 'count') {
    const amount = amountText(metric.value, metric.unit, metric.atLeast);
    return [`${metric.lead} ${amount} ${metric.what}`];
  }
  const { subject, unit } = metric;
  if (metric.type === 'change') {
    // only with a verb first: a noun form would move the number behind the subject, which may hold a second clause
    const by = amountText(metric.by, unit);
    return VERBS[metric.direction].map((verb) => `${verb} ${subject} by ${by}`);
  }
  const range = `${subject} from ${amountText(metric.from, unit)} to ${amountText(metric.to, unit)}`;
  const direction = metric.to < metric.from ? 'decrease' : 'increase';
  return [...VERBS[direction].map((verb) => `${verb} ${range}`), range];
}

// Every wording of a result. With a time span, each of them also in a form that ends with it.
export function wordingsOf(metric: Metric): string[] {
  const wordings = withoutPeriod(metric);
  const { period } = metric;
  const timed = period === null ? [] : wordings.map((wording) => `${wording} ${period}`);
  return [...new Set([...wordings, ...timed])];
}

const NUMBER_WORDS = new Set(
  [
    'two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen',
    'seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety',
    'dozen dozens hundred hundreds thousand thousands million millions billion billions trillion',
    'trillions lakh lakhs crore crores hundredth thousandth millionth billionth',
    'zero half thirds quarters fifths tenths decade decades percent twice thrice',
  ]
    .join(' ')
    .split(' '),
);

// "double", "tripled", "halving" and the like
const MULTIPLE =
  /^(?:doubl|tripl|quadrupl|quintupl|sextupl|septupl|octupl|nonupl|decupl|centupl|halv)(?:e|es|ed|ing)$/;

// ...and a number word with "fold", such as "fivefold"
const isNumberWord = (word: string) =>
  NUMBER_WORDS.has(word) ||
  MULTIPLE.test(word) ||
  (word.endsWith('fold') && NUMBER_WORDS.has(word.slice(0, -4)));

// punctuation that stands around a word, and is no part of a number
const OPENING = new Set('([{<"\'“‘«,;:!?*…');
const CLOSING = new Set(')]}>"\'”’».,;:!?*…');

// by a loop: a pattern anchored at the end takes quadratic time on a long run of punctuation
function bare(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && OPENING.has(word[start]!)) {
    start += 1;
  }
  while (end > start && CLOSING.has(word[end - 1]!)) {
    end -= 1;
  }
  return word.slice(start, end);
}

// The words of a text that state a number: those with a digit, and those that hold a number word among their
// runs of letters, so that "hundred+" and "two/three" count. "one" is no number word, as it mostly isn't one.
export function numbersIn(text: string): string[] {
  return text
    .split(/[\s–—]+/)
    .map(bare)
    .filter(
      (word) =>
        /\p{N}/u.test(word) || (word.toLowerCase().match(/\p{L}+/gu) ?? []).some(isNumberWord),
    );
}

// what makes a number with a hyphen an amount: "500-plus", "3-times", "four-to-one"
const OF_AN_AMOUNT = new Set(
  'plus minus time times x fold odd ish to pct percentage k m mm mn mil mio b bn bil t tn tr trn grand'.split(
    ' ',
  ),
);

// A number or number word, a hyphen and words that say what something is like, such as "four-person" or
// "5,000-seat". A resume's text may use it when it cites an accomplishment whose line or part holds it.
// "two-thirds" and "500-plus" are amounts. A number that reads as a year makes a time, as in "2019-present",
// also where it is meant as a count.
export function isCompound(word: string): boolean {
  const [first = '', ...rest] = word.split('-');
  return (
    rest.length > 0 &&
    ((/^\d[\d,.]*$/.test(first) && !/^(?:19|20)\d\d$/.test(first)) ||
      (/^\p{L}+$/u.test(first) && numbersIn(first).length > 0)) &&
    rest.every(
      (part) =>
        /^\p{L}+$/u.test(part) &&
        !OF_AN_AMOUNT.has(part.toLowerCase()) &&
        numbersIn(part).length === 0,
    )
  );
}

// "40 hours+" is read as "40+ hours", and "30 percent" as "30%"
const numbersOf = (text: string) =>
  numbersIn(
    text
      .replace(/(\d)( \p{L}+)\+(?![+\p{L}\d])/gu, '$1+$2')
      .replace(/(\d\+?)\s*(?:percent\b|%)/gi, '$1%'),
  );

// "1,200" and "1200" are one number, and so are "90+%" and "90%+"
const same = (word: string) =>
  word
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '')
    .replace(/(?<=\d)\+([%x])/i, '$1+')
    .toLowerCase();

function amountsOf(metric: Metric): string[] {
  if (metric.type === 'count') {
    return [amountText(metric.value, metric.unit, metric.atLeast)];
  }
  const values = metric.type === 'change' ? [metric.by] : [metric.from, metric.to];
  return values.map((value) => amountText(value, metric.unit));
}

// Every text of a result that can hold a number: a wording states them all
function textsOf(metric: Metric): string[] {
  const words = metric.type === 'count' ? [metric.lead, metric.what] : [metric.subject];
  return [...amountsOf(metric), ...words, metric.period ?? ''];
}

// The numbers of an accomplishment's line that no result or skill of it holds, compounds aside. It is a hint
// for the user, and anything doubtful counts as not held.
export function uncoveredNumbers({
  text,
  metrics,
  skills,
}: Pick<
  Extract<FactPayload, { kind: 'accomplishment' }>,
  'text' | 'metrics' | 'skills'
>): string[] {
  const held = new Set([...metrics.flatMap(textsOf), ...skills].flatMap(numbersOf).map(same));
  return [...new Set(numbersOf(text).filter((word) => !held.has(same(word)) && !isCompound(word)))];
}
