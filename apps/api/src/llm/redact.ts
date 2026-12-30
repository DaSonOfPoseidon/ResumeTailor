import type { ContactInfo } from '@resumetailor/shared';
import { parsePhoneNumberFromString, searchPhoneNumbersInText } from 'libphonenumber-js';
import { UNSPACED } from '../common/unspaced.js';

// placeholder -> the original value
export type ContactMap = Record<string, string>;

// What is taken out of a text: the user's contact details, with every name they confirmed
export type Redaction = ContactInfo & { otherNames?: string[] };

// LITERAL is no contact detail: it stands for text that looked like a placeholder before anything was replaced
type Kind = 'NAME' | 'NAME_PART' | 'EMAIL' | 'PHONE' | 'ADDRESS' | 'URL' | 'LITERAL';

// One piece of text to replace: where it is, what it is, and which value it stands for. Two spans with
// the same `key` get the same placeholder.
type Span = { start: number; end: number; kind: Kind; key: string };
// One of the user's own values, and the patterns that find it in a folded text
type Known = {
  kind: Kind;
  key: string;
  // what the placeholder restores to; undefined means the text as it was written
  value: string | undefined;
  patterns: RegExp[];
  // a last check of what a pattern found
  accepts: (found: string) => boolean;
};

const DEFAULT_COUNTRY = 'US';
// starts only where a run of its characters starts, or a long word would take quadratic time
const EMAIL =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

// Sites where a URL is a person's profile or page: every URL on them is redacted
const PROFILE_HOSTS = [
  'linkedin.com',
  'github.com',
  'github.io',
  'gitlab.com',
  'gitlab.io',
  'bitbucket.org',
  'twitter.com',
  'x.com',
  'facebook.com',
  'instagram.com',
  'stackoverflow.com',
  'medium.com',
  'substack.com',
  'behance.net',
  'dribbble.com',
  'kaggle.com',
  'huggingface.co',
  'codepen.io',
  'leetcode.com',
  'hackerrank.com',
  'orcid.org',
  'researchgate.net',
  'xing.com',
  'about.me',
  'linktr.ee',
];
// a URL candidate: with a scheme, or a bare domain with at least a TLD (and maybe a path). Whether it
// is redacted is decided by `isPersonalUrl`.
const URL_CANDIDATE =
  /https?:\/\/[^\s<>"'`)\]}]+|(?<![\w@./-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"'`)\]}]*)?/gi;
const PLACEHOLDER = /\[\[CONTACT_[A-Z]+(?:_[A-Z]+)*(?:_\d+)?\]\]/gi;
// Titles and suffixes that come with a name. Postings use some of them ("PhD required"), so they are not
// parts of the name. Those that are also names, such as "Md", are left out.
const NAME_SUFFIXES = new Set(['phd', 'mba', 'cpa', 'pmp', 'esq', 'jr', 'sr', 'ii', 'iii', 'iv']);
// shortest name part that marks a URL as the applicant's: shorter ones ("Li") appear in too many hosts
const MIN_URL_NAME_PART = 3;
const ALNUM = /[\p{L}\p{Nd}]/u;

// Characters that Unicode doesn't take apart into a plain one, but that people and PDFs use for one another
const PLAIN = new Map<string, string>([
  ...[...'\u2018\u2019\u201b\u02bc\u02b9\u2032\u00b4\u0060'].map((c) => [c, "'"] as const),
  ...[...'\u2010\u2011\u2012\u2013\u2014\u2015\u2212'].map((c) => [c, '-'] as const),
  ...Object.entries({ ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D', ı: 'i' }),
  ...Object.entries({ ё: 'е', Ё: 'Е' }),
  ...Object.entries({ æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ß: 'ss', þ: 'th', Þ: 'TH' }),
  // the digits of the two Arabic sets, which the phone library reads too
  ...[...'0123456789'].flatMap((digit, i) => [
    [String.fromCharCode(0x660 + i), digit] as const,
    [String.fromCharCode(0x6f0 + i), digit] as const,
  ]),
]);

// Scripts whose marks are accents or optional vowels, so a letter without them is the same letter. In others
// (Korean, Japanese, the Indian scripts, Cyrillic) taking a letter apart gives a different one.
const OPTIONAL_MARKS = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}]/u;
// One letter as it may be typed: a Korean syllable in its parts, or a character with the marks after it
const LETTER = /[\u1100-\u115f][\u1160-\u11a7][\u11a8-\u11ff]?|\P{M}[\p{M}\uff9e\uff9f]*|\p{M}+/gsu;

function foldLetter(letter: string): string {
  if (letter.length === 1 && letter <= '\u007f' && letter !== '`') {
    return letter;
  }
  // a superscript is a footnote mark, not a digit of the number before it
  if (/^\p{No}/u.test(letter)) {
    return letter;
  }
  const [base = '', ...marks] = letter;
  const plain = PLAIN.get(base);
  const bare =
    plain !== undefined || OPTIONAL_MARKS.test(base) || base <= '\u007f'
      ? (plain ?? letter.normalize('NFKD')).replace(/\p{M}/gu, '')
      : (base + marks.join('')).normalize('NFKC');
  return (PLAIN.get(bare) ?? bare).replace(/\p{Cf}/gu, '');
}

// A text with accents, ligatures, full-width characters and typographic quotes and dashes made plain, and
// invisible characters (soft hyphens) left out. Every search runs on this, so a value is found however it
// is typed. `span` turns a range of `text` into the range of the original it came from.
type Folded = { text: string; span(start: number, end: number): { start: number; end: number } };

function foldText(original: string): Folded {
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { 0: letter, index } of original.matchAll(LETTER)) {
    const plain = foldLetter(letter);
    for (let i = 0; i < plain.length; i += 1) {
      starts.push(index);
      ends.push(index + letter.length);
    }
    text += plain;
  }
  return { text, span: (start, end) => ({ start: starts[start]!, end: ends[end - 1]! }) };
}

const fold = (value: string): string => foldText(value).text;

// Without the run of `chars` at its end. A regex with "+$" takes quadratic time when a long run is not at
// the end.
function trimEnd(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1]!)) {
    end -= 1;
  }
  return value.slice(0, end);
}
const trimPunctuation = (url: string) => trimEnd(url, '.,;:!?');

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A name also has its hyphens written as spaces and its apostrophes left out, and the other way round:
// "Smith-Jones" and "Smith Jones", "O'Neil", "O Neil" and "ONeil"
function nameRegex(name: string): RegExp {
  const plain = fold(name).trim();
  const source = flexible(plain, /[\s\-\u00b7\u30fb]/)
    .replace(/'/g, "['\\s]?")
    // the one place where a stored name without its apostrophe can miss it
    .replace(/(?<=^|[+*])([OD])(?=\p{Lu})/gu, "$1['\\s]?");
  return new RegExp(guarded(plain, source), 'giu');
}

// Matches the value literally (both sides folded), with any run of whitespace standing for any other,
// in any case. An edge that is a letter or digit must not touch another one ("Doe" is not found inside
// "Doerr"), except in scripts that don't separate words.
function literal(value: string): RegExp {
  const plain = fold(value).trim();
  return new RegExp(guarded(plain, flexible(plain)), 'giu');
}

// The text with any whitespace standing for any other. Next to a character of a script that separates no
// words there may be some or none, whatever the text itself has: a PDF often spaces such characters out.
// `separator` is what else can stand between two words, besides whitespace.
function flexible(plain: string, separator = /\s/): string {
  let source = '';
  let previous = '';
  let spaced = false;
  for (const char of plain) {
    if (separator.test(char)) {
      spaced = true;
      continue;
    }
    if (previous !== '' && (UNSPACED.test(previous) || UNSPACED.test(char))) {
      source += `${separator.source}*`;
    } else if (spaced) {
      source += `${separator.source}+`;
    }
    source += escapeRegex(char);
    previous = char;
    spaced = false;
  }
  return source;
}

function guarded(plain: string, source: string): string {
  const bounded = (edge: string) => ALNUM.test(edge) && !UNSPACED.test(edge);
  const before = bounded(plain.at(0) ?? '') ? '(?<![\\p{L}\\p{Nd}])' : '';
  const after = bounded(plain.at(-1) ?? '') ? '(?![\\p{L}\\p{Nd}])' : '';
  // a mark after it makes the last letter another one, in the scripts that keep their marks
  return `${before}${source}(?!\\p{M})${after}`;
}

// Matches an address line whatever separates its words: a comma, a line break, a dash. Punctuation around
// it is optional. A line of one word is matched literally, since "4" on its own is no address.
function addressRegex(line: string): RegExp {
  const plain = fold(line).trim();
  const words = plain.match(/[\p{L}\p{Nd}]+/gu) ?? [];
  if (words.length < 2) {
    return literal(line);
  }
  const lead = /^[^\p{L}\p{Nd}]*/u.exec(plain)![0];
  const trail = /[^\p{L}\p{Nd}]*$/u.exec(plain)![0];
  const optional = (edge: string) => (edge === '' ? '' : `(?:${escapeRegex(edge)})?`);
  const source = words.slice(1).reduce((all, word, i) => {
    const touching = UNSPACED.test([...words[i]!].at(-1)!) || UNSPACED.test([...word][0]!);
    return `${all}[^\\p{L}\\p{Nd}]{${touching ? 0 : 1},20}${flexible(word)}`;
  }, flexible(words[0]!));
  const body = guarded(words.join(' '), source);
  return new RegExp(`${optional(lead)}${body}${optional(trail)}`, 'giu');
}

function matches(
  text: string,
  pattern: RegExp,
  make: (found: { start: number; end: number; text: string }) => Span | null,
): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(pattern)) {
    const span = make({ start: m.index, end: m.index + m[0].length, text: m[0] });
    if (span !== null) {
      spans.push(span);
    }
  }
  return spans;
}

// A URL without its scheme, "www.", trailing punctuation and trailing slash, lowercased
function urlCore(url: string): string {
  const bare = trimPunctuation(url.trim())
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '');
  return trimEnd(bare, '/').toLowerCase();
}

// Whether a URL belongs to the applicant: it is on a profile site, or its host or path holds one of the
// name's tokens
function isPersonalUrl(url: string, nameTokens: string[]): boolean {
  const lower = url.toLowerCase();
  const host = lower
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/)[0]!
    .replace(/^.*@/, '')
    .replace(/:\d+$/, '');
  return (
    PROFILE_HOSTS.some((site) => host === site || host.endsWith(`.${site}`)) ||
    nameTokens.some((token) => lower.includes(token))
  );
}

// "Mueller" for "Müller", as people write it where the keyboard has no umlauts
function transliterate(value: string): string {
  const pairs: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', å: 'aa', ø: 'oe' };
  return value.normalize('NFC').replace(/[äöüåø]/gi, (letter) => {
    const pair = pairs[letter.toLowerCase()]!;
    return letter === letter.toLowerCase() ? pair : pair[0]!.toUpperCase() + pair.slice(1);
  });
}

// Whether a match of a name part, found in any case, is the name. It isn't in all lower case, unless it is
// stored that way: "will" in a posting is not the name "Will", but "DOE" and "McDonald" are names however
// "Doe" and "MCDONALD" are stored. Scripts without case always count.
function isNameSpelling(found: string, stored: string): boolean {
  return found !== found.toLowerCase() || found === fold(stored) || found.toUpperCase() === found;
}

// What marks a URL as the applicant's: a part of the name, or the whole name written as one word or joined
// by a dot, dash or underscore ("li-wu"), without accents or apostrophes, or a half of a hyphenated part
function urlNameTokens(nameParts: string[], halves: string[]): string[] {
  // each list of words with and without accents, and with and without what isn't a letter
  const spell = (parts: string[]) => {
    const spellings = [fold, (part: string) => fold(transliterate(part))].map((form) =>
      parts.map((part) => form(part).toLowerCase()),
    );
    const bare = spellings.map((words) =>
      words.map((word) => word.replace(/[^\p{L}\p{Nd}]/gu, '')),
    );
    return [...spellings, ...bare];
  };
  const joined = nameParts.length > 1 ? ['', '.', '-', '_'] : [];
  return [
    ...new Set([
      ...[...spell(nameParts), ...spell(halves)]
        .flat()
        .filter((word) => word.length >= MIN_URL_NAME_PART),
      ...spell(nameParts).flatMap((words) => joined.map((joiner) => words.join(joiner))),
    ]),
  ];
}

// The digits of a known phone: the number inside its country, the country's calling code, and the prefix
// ("0" in most of Europe) that calls from inside the country put in front
type PhoneParts = { digits: string; callingCode: string; trunk: string };

function phoneParts(value: string): PhoneParts {
  const parsed = parsePhoneNumberFromString(value, DEFAULT_COUNTRY);
  if (parsed === undefined) {
    return { digits: value.replace(/\D/g, ''), callingCode: '', trunk: '' };
  }
  const digits = parsed.nationalNumber;
  const national = parsed.formatNational().replace(/\D/g, '');
  return {
    digits,
    callingCode: parsed.countryCallingCode,
    trunk: national.endsWith(digits) ? national.slice(0, -digits.length) : '',
  };
}

// Two extensions of one number are two values
function withExtension(number: string, ext: string | undefined): string {
  return ext ? `${number};ext=${ext}` : number;
}

// The same number written differently has the same key
function phoneKey(value: string): string {
  const parsed = parsePhoneNumberFromString(value, DEFAULT_COUNTRY);
  return parsed === undefined ? value.replace(/\D/g, '') : withExtension(parsed.number, parsed.ext);
}

// A number that is not a valid one for its country (so the phone finder skips it) can still be a
// known contact value: its digits, in order, with any punctuation or spacing between them, after its
// calling code ("+44", "0044", "+44 (0)"), its trunk prefix, or neither. The finder also takes a number
// without a calling code for a US one, so this is what finds the national form of any other country's.
function digitRegex({ digits, callingCode, trunk }: PhoneParts): RegExp {
  const gap = '[\\s()./\\-\\u00b7]*';
  const spaced = (value: string) => [...value].join(gap);
  const trunkPrefix = trunk === '' ? '' : `\\(?${spaced(trunk)}${gap}`;
  const prefixes = [
    ...(callingCode === ''
      ? []
      : [
          `\\+?(?:(?:00|011)${gap})?${spaced(callingCode)}${gap}` +
            (trunkPrefix === '' ? '' : `(?:${trunkPrefix})?`),
        ]),
    ...(trunkPrefix === '' ? [] : [trunkPrefix]),
  ];
  const prefix = prefixes.length === 0 ? '' : `(?:${prefixes.join('|')})?`;
  return new RegExp(`(?<!\\d)${prefix}${spaced(digits)}(?!\\d)`, 'g');
}

function normalizeSpaces(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

// The first phone number in the text. The library searches lazily, so the rest is not read: finding all of
// them on every pass of the loop below would take quadratic time.
function nextPhone(text: string) {
  for (const found of searchPhoneNumbersInText(text, DEFAULT_COUNTRY)) {
    return found;
  }
  return undefined;
}

// The phone numbers in the text, with the library's matches corrected where they are too long: it reads
// a comma or semicolon followed by digits as an extension, so "415-867-5309, 415-867-5309" comes back
// as one number with the second one swallowed. A match is cut where its number ends, unless the text
// there says "ext" or "x", and the search carries on from the cut. Takes a folded text.
function findPhones(text: string): Span[] {
  const spans: Span[] = [];
  let from = 0;
  while (from < text.length) {
    const found = nextPhone(text.slice(from));
    if (found === undefined) {
      break;
    }
    const start = from + found.startsAt;
    let end = from + found.endsAt;
    const ext = found.number.ext ?? '';
    const matched = text.slice(start, end);
    let cutOff = false;
    const digits = matched.replace(/\D/g, '').length - ext.length;
    if (ext !== '') {
      // the index just past the last digit that belongs to the number itself
      let seen = 0;
      let cut = 0;
      for (let i = 0; i < matched.length; i += 1) {
        if (/\d/.test(matched[i]!) && (seen += 1) === digits) {
          cut = i + 1;
          break;
        }
      }
      if (cut > 0 && !/^\s*(?:ext|x|#)/i.test(matched.slice(cut))) {
        end = start + cut;
        cutOff = true;
      }
    }
    spans.push({
      start,
      end,
      kind: 'PHONE',
      key: withExtension(found.number.number, cutOff ? undefined : ext),
    });
    // always moves on, whatever the library returned
    from = Math.max(end, start + 1);
  }
  return spans;
}

// Whether a match of the known URL `core` is that URL and nothing more, and not a subdomain, a longer host, or
// a part of another address
function isWholeUrl(
  text: string,
  found: { start: number; end: number; text: string },
  core: string,
) {
  return (
    found.text.replace(/^(?:https?:\/\/)?(?:www\.)?/i, '').length === core.length &&
    !/[/@:=]/.test(text[found.start - 1] ?? '') &&
    !/^\.[\w-]/.test(text.slice(found.end, found.end + 2))
  );
}

// The parts of a name that count on their own, and the halves of the hyphenated ones
function partsOfName(name: string): { parts: string[]; halves: string[] } {
  const parts = [
    ...new Set(
      name
        .split(/\s+/)
        // "Doe," in "Jane Doe, PhD" is the name part "Doe"
        .map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, ''))
        .filter(
          (part) => part.length >= 2 && !NAME_SUFFIXES.has(part.replaceAll('.', '').toLowerCase()),
        ),
    ),
  ];
  // each half of a hyphenated part is a name of its own. A short one ("Al", "El") is too often another word.
  const halves = parts
    .flatMap((part) =>
      /[-\u00b7\u30fb]/.test(fold(part)) ? part.split(/[^\p{L}\p{M}\p{N}'\u2019]+/u) : [],
    )
    .filter((half) => half.length >= 3 && !parts.includes(half));
  return { parts, halves };
}

// Swaps contact details for placeholders. One redactor keeps its numbering across several texts (the
// system text and the prompt of one call), so the same value has the same placeholder in all of them.
export function createRedactor(info: Redaction | null) {
  const known: Known[] = [];
  const add = (
    kind: Kind,
    key: string,
    value: string | undefined,
    patterns: RegExp[],
    accepts: Known['accepts'] = () => true,
  ) => known.push({ kind, key, value, patterns, accepts });

  const name = info?.name?.trim();
  const names = [name, ...(info?.otherNames ?? []).map((other) => other.trim())].filter(
    (one) => one !== undefined && one !== '',
  ) as string[];
  const nameTokens = names.flatMap((one) => {
    const { parts, halves } = partsOfName(one);
    return urlNameTokens(parts, halves);
  });
  // each whole name (any case), then each part on its own placeholder, in the forms names are written in
  for (const one of names) {
    add('NAME', one === name ? 'name' : `written:${one}`, one, [nameRegex(one)]);
  }
  const parts = names.map(partsOfName).flatMap(({ parts, halves }) => [...parts, ...halves]);
  for (const part of new Set(parts)) {
    add(
      'NAME_PART',
      part,
      part,
      [...new Set([fold(part), fold(transliterate(part))])].map((form) => nameRegex(form)),
      (found) => isNameSpelling(found, part),
    );
  }
  for (const email of info?.emails ?? []) {
    if (email.trim()) {
      add('EMAIL', email.trim().toLowerCase(), email.trim(), [literal(email)]);
    }
  }
  for (const phone of info?.phones ?? []) {
    const parts = phoneParts(fold(phone));
    if (parts.digits.length >= 7) {
      const key = phoneKey(fold(phone));
      const number = key.replace(/;ext=.*/, '');
      add('PHONE', key, phone.trim(), key === number ? [digitRegex(parts)] : []);
      if (key !== number) {
        // the digits alone, without the listed extension, are another value
        add('PHONE', number, undefined, [digitRegex(parts)]);
      }
    }
  }
  for (const line of info?.addressLines ?? []) {
    if (line.trim()) {
      add('ADDRESS', normalizeSpaces(line), line.trim(), [addressRegex(line)]);
    }
  }
  for (const url of info?.urls ?? []) {
    const core = urlCore(fold(url));
    if (core) {
      // Subdomains are taken along. The start is that of a whole host name, so "notsite.example" is another one.
      const pattern = new RegExp(
        `(?<![\\w-]|[\\w-]\\.)(?:https?://)?(?:[\\w-]+\\.)*${escapeRegex(core)}(?![\\w-])`,
        'gi',
      );
      // a slash after it stays in the text, so it is not part of the value either
      add('URL', core, trimEnd(url.trim(), '/'), [pattern]);
    }
  }

  const placeholders = new Map<string, string>();
  const counts: Record<Kind, number> = {
    NAME: 0,
    NAME_PART: 0,
    EMAIL: 0,
    PHONE: 0,
    ADDRESS: 0,
    URL: 0,
    LITERAL: 0,
  };
  const canonical = new Map<string, string>();
  const map: ContactMap = {};

  function placeholderFor(kind: Kind, key: string): string {
    const id = `${kind}:${key}`;
    let placeholder = placeholders.get(id);
    if (placeholder === undefined) {
      counts[kind] += 1;
      // the name as the user writes it comes first, and has no number
      placeholder =
        kind === 'NAME' && key === 'name'
          ? '[[CONTACT_NAME]]'
          : `[[CONTACT_${kind}_${counts[kind]}]]`;
      placeholders.set(id, placeholder);
    }
    return placeholder;
  }

  // the user's own values are numbered first, in the order given, and restore as the user wrote them
  for (const { kind, key, value } of known) {
    // of two ways to write one value, the first stays
    if (value !== undefined && !canonical.has(placeholderFor(kind, key))) {
      canonical.set(placeholderFor(kind, key), value);
    }
  }

  // Everything to replace in a folded text, with positions in that text
  function detect(text: string): Span[] {
    return [
      ...known.flatMap(({ kind, key, patterns, accepts }) =>
        patterns.flatMap((pattern) =>
          matches(text, pattern, (found) => {
            if (!accepts(found.text)) {
              return null;
            }
            // only a URL that stands alone may come back as the user stored it, scheme included
            const whole = kind !== 'URL' || isWholeUrl(text, found, key);
            return { ...found, kind, key: whole ? key : `written:${found.text}` };
          }),
        ),
      ),
      // A posting can hold the text of a placeholder. Left as it is, it would come back as the applicant's
      // real contact detail.
      ...matches(text, PLACEHOLDER, (found) => ({ ...found, kind: 'LITERAL', key: found.text })),
      ...matches(text, EMAIL, (found) => ({
        ...found,
        kind: 'EMAIL',
        key: found.text.toLowerCase(),
      })),
      ...matches(text, URL_CANDIDATE, (found) => {
        const url = trimEnd(trimPunctuation(found.text), '/');
        return isPersonalUrl(url, nameTokens)
          ? { start: found.start, end: found.start + url.length, kind: 'URL', key: urlCore(url) }
          : null;
      }),
      ...findPhones(text),
    ];
  }

  function redact(text: string): string {
    const folded = foldText(text);
    // the earliest span wins, and of two that start together the longer; of one that overlaps it, only the
    // rest is replaced
    const spans = detect(folded.text)
      .map((span) => ({ ...span, ...folded.span(span.start, span.end) }))
      .sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
    let out = '';
    let at = 0;
    for (const span of spans) {
      if (span.end <= at) {
        continue;
      }
      const start = Math.max(span.start, at);
      const written = text.slice(start, span.end);
      let { kind, key } = span;
      if (start > span.start) {
        // the rest of an overlapped value stands for itself
        kind = kind === 'NAME' ? 'NAME_PART' : kind;
        key = `rest:${written}`;
      } else if (kind === 'NAME_PART') {
        // each spelling of a name part has its own placeholder, so the text comes back as it was written
        key = written;
      } else if (kind === 'NAME' && normalizeSpaces(written) !== normalizeSpaces(name ?? '')) {
        // so does a name spelled another way than the user's
        key = `written:${written}`;
      }
      const placeholder = placeholderFor(kind, key);
      map[placeholder] ??= canonical.get(placeholder) ?? written;
      out += text.slice(at, start) + placeholder;
      at = span.end;
    }
    return out + text.slice(at);
  }

  return { redact, map };
}

// Replaces the contact details in one text with placeholders:
// - the values in `info`, however they are typed: any case, accents, quotes or dashes. A single part of the
//   name doesn't count in all lower case, where it may be a word;
// - any email, and any phone number the phone library finds (US numbers without a country code, and
//   international ones);
// - URLs that are the applicant's: those in `info`, those on profile sites such as LinkedIn and GitHub, and
//   those whose host or path holds a part of the name. Other URLs (the company's site, an application link)
//   are left as they are.
// The same value always gets the same placeholder. `map` holds only the placeholders in the returned text.
export function redactContacts(
  text: string,
  info: Redaction | null,
): { text: string; map: ContactMap } {
  const redactor = createRedactor(info);
  return { text: redactor.redact(text), map: redactor.map };
}

// Puts the original values back in every string of the value, however deeply nested. Placeholders that
// are not in the map stay as they are. Returns a copy.
export function restoreContacts<T>(value: T, map: ContactMap): T {
  if (typeof value === 'string') {
    return value.replace(PLACEHOLDER, (found) => map[found.toUpperCase()] ?? found) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => restoreContacts(item, map)) as T;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, restoreContacts(item, map)]),
    ) as T;
  }
  return value;
}
