import type { ContactInfo } from '@resumetailor/shared';
import { findPhoneNumbersInText, parsePhoneNumberFromString } from 'libphonenumber-js';

// placeholder -> the original value
export type ContactMap = Record<string, string>;

type Kind = 'NAME' | 'NAME_PART' | 'EMAIL' | 'PHONE' | 'ADDRESS' | 'URL';

// One piece of text to replace: where it is, what it is, and which value it stands for. Two spans with
// the same `key` get the same placeholder.
type Span = { start: number; end: number; kind: Kind; key: string; value: string };

const DEFAULT_COUNTRY = 'US';
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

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
// shortest name part that marks a URL as the applicant's: shorter ones ("Li") appear in too many hosts
const MIN_URL_NAME_PART = 3;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const ALNUM = /[\p{L}\p{N}]/u;
// a letter may end in a combining accent
const LETTER_END = /[\p{L}\p{N}\p{M}]/u;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Matches the value literally, with any run of whitespace standing for any other, case-insensitively
// unless asked otherwise. An edge that is a letter or digit must not touch another one ("Doe" is not
// found inside "Doerr").
function literal(value: string, ignoreCase = true): RegExp {
  const parts = value.trim().split(/\s+/).map(escapeRegex);
  const source = parts.join('\\s+');
  const first = value.trim().at(0) ?? '';
  const last = value.trim().at(-1) ?? '';
  const before = ALNUM.test(first) ? '(?<![\\p{L}\\p{N}])' : '';
  const after = LETTER_END.test(last) ? '(?![\\p{L}\\p{N}\\p{M}])' : '';
  return new RegExp(`${before}${source}${after}`, ignoreCase ? 'giu' : 'gu');
}

function matches(text: string, pattern: RegExp, make: (m: RegExpExecArray) => Span | null): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(pattern)) {
    const span = make(m as RegExpExecArray);
    if (span !== null) {
      spans.push(span);
    }
  }
  return spans;
}

// A URL without its scheme, "www.", trailing punctuation and trailing slash, lowercased
function urlCore(url: string): string {
  return url
    .trim()
    .replace(TRAILING_PUNCTUATION, '')
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

// Whether a URL belongs to the applicant: it is on a profile site, or its host or path holds a part of
// the applicant's name (or the whole name written as one word, or joined by a dot, dash or underscore)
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

// A part of a name as people write it: as stored, in capitals or capitalised ("DOE, JANE" in a resume
// header), with or without its accents, and with accents as separate characters (some PDFs). Never in
// lower case, unless it is stored that way, so that "will" in a posting is not taken for the name "Will".
function nameForms(part: string): string[] {
  const composed = part.normalize('NFC');
  const plain = part.normalize('NFD').replace(/\p{M}/gu, '');
  const capitalised = (value: string) =>
    value.toLowerCase().replace(/(?<!\p{L})\p{L}/gu, (letter) => letter.toUpperCase());
  const forms = [composed, plain].flatMap((value) => [
    value,
    value.toUpperCase(),
    capitalised(value),
  ]);
  return [...new Set([part, ...forms, ...forms.map((form) => form.normalize('NFD'))])];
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

// The same number written differently has the same key
function phoneKey(value: string): string {
  return parsePhoneNumberFromString(value, DEFAULT_COUNTRY)?.number ?? value.replace(/\D/g, '');
}

// A number that is not a valid one for its country (so the phone finder skips it) can still be a
// known contact value: its digits, in order, with any punctuation or spacing between them, after its
// calling code ("+44", "0044", "+44 (0)"), its trunk prefix, or neither. The finder also takes a number
// without a calling code for a US one, so this is what finds the national form of any other country's.
function digitRegex({ digits, callingCode, trunk }: PhoneParts): RegExp {
  const gap = '[\\s().\\-\\u2013]*';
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

// The phone numbers in the text, with the library's matches corrected where they are too long: it reads
// a comma or semicolon followed by digits as an extension, so "415-867-5309, 415-867-5309" comes back
// as one number with the second one swallowed. A match is cut where its number ends, unless the text
// there says "ext" or "x", and the search carries on from the cut.
function findPhones(text: string): Span[] {
  const spans: Span[] = [];
  let from = 0;
  while (from < text.length) {
    const [found] = findPhoneNumbersInText(text.slice(from), DEFAULT_COUNTRY);
    if (found === undefined) {
      break;
    }
    const start = from + found.startsAt;
    let end = from + found.endsAt;
    const ext = found.number.ext ?? '';
    const matched = text.slice(start, end);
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
      if (!/^\s*(?:ext|x|#)/i.test(matched.slice(cut))) {
        end = start + cut;
      }
    }
    spans.push({
      start,
      end,
      kind: 'PHONE',
      key: found.number.number,
      value: text.slice(start, end),
    });
    from = end;
  }
  return spans;
}

// Swaps contact details for placeholders. One redactor keeps its numbering across several texts (the
// system text and the prompt of one call), so the same value has the same placeholder in all of them.
export function createRedactor(info: ContactInfo | null) {
  const known: { kind: Kind; key: string; value: string; spans: (text: string) => Span[] }[] = [];

  const name = info?.name?.trim();
  const nameParts = [
    ...new Set(
      (name ?? '')
        .split(/\s+/)
        // "Doe," in "Jane Doe, PhD" is the name part "Doe"
        .map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, ''))
        .filter((part) => part.length >= 2),
    ),
  ];
  const nameTokens: string[] = [];
  if (name) {
    // the whole name (any case), then each part on its own placeholder, in the forms names are written in.
    // Each form has its own placeholder, so the text comes back as it was written.
    known.push({
      kind: 'NAME',
      key: 'name',
      value: name,
      spans: (text) =>
        matches(text, literal(name), (m) => ({
          start: m.index,
          end: m.index + m[0].length,
          kind: 'NAME',
          key: 'name',
          value: name,
        })),
    });
    for (const part of nameParts) {
      known.push({
        kind: 'NAME_PART',
        key: part,
        value: part,
        spans: (text) =>
          nameForms(part).flatMap((form) =>
            matches(text, literal(form, false), (m) => ({
              start: m.index,
              end: m.index + m[0].length,
              kind: 'NAME_PART',
              key: form,
              value: form,
            })),
          ),
      });
    }
    const words = name.toLowerCase().split(/\s+/);
    nameTokens.push(
      ...words.filter((word) => word.length >= MIN_URL_NAME_PART),
      ...(words.length > 1 ? ['', '.', '-', '_'].map((joiner) => words.join(joiner)) : []),
    );
  }
  for (const email of info?.emails ?? []) {
    if (email.trim()) {
      const key = email.trim().toLowerCase();
      known.push({
        kind: 'EMAIL',
        key,
        value: email.trim(),
        spans: (text) =>
          matches(text, literal(email), (m) => ({
            start: m.index,
            end: m.index + m[0].length,
            kind: 'EMAIL',
            key,
            value: email.trim(),
          })),
      });
    }
  }
  for (const phone of info?.phones ?? []) {
    const parts = phoneParts(phone);
    if (parts.digits.length >= 7) {
      const key = phoneKey(phone);
      known.push({
        kind: 'PHONE',
        key,
        value: phone.trim(),
        spans: (text) =>
          matches(text, digitRegex(parts), (m) => ({
            start: m.index,
            end: m.index + m[0].length,
            kind: 'PHONE',
            key,
            value: phone.trim(),
          })),
      });
    }
  }
  for (const line of info?.addressLines ?? []) {
    if (line.trim()) {
      const key = normalizeSpaces(line);
      known.push({
        kind: 'ADDRESS',
        key,
        value: line.trim(),
        spans: (text) =>
          matches(text, literal(line), (m) => ({
            start: m.index,
            end: m.index + m[0].length,
            kind: 'ADDRESS',
            key,
            value: line.trim(),
          })),
      });
    }
  }
  for (const url of info?.urls ?? []) {
    const core = urlCore(url);
    if (core) {
      known.push({
        kind: 'URL',
        key: core,
        value: url.trim(),
        spans: (text) =>
          matches(
            text,
            new RegExp(`(?:https?://)?(?:www\\.)?${escapeRegex(core)}/*`, 'gi'),
            (m) => ({
              start: m.index,
              end: m.index + m[0].length,
              kind: 'URL',
              key: core,
              value: url.trim(),
            }),
          ),
      });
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
  };
  const canonical = new Map<string, string>();
  const map: ContactMap = {};

  function placeholderFor(kind: Kind, key: string): string {
    const id = `${kind}:${key}`;
    let placeholder = placeholders.get(id);
    if (placeholder === undefined) {
      if (kind === 'NAME') {
        placeholder = '[[CONTACT_NAME]]';
      } else {
        counts[kind] += 1;
        placeholder = `[[CONTACT_${kind}_${counts[kind]}]]`;
      }
      placeholders.set(id, placeholder);
    }
    return placeholder;
  }

  // the user's own values are numbered first, in the order given, and restore as the user wrote them
  for (const item of known) {
    canonical.set(placeholderFor(item.kind, item.key), item.value);
  }

  function detect(text: string): Span[] {
    return [
      ...matches(text, EMAIL, (m) => ({
        start: m.index,
        end: m.index + m[0].length,
        kind: 'EMAIL',
        key: m[0].toLowerCase(),
        value: m[0],
      })),
      ...matches(text, URL_CANDIDATE, (m) => {
        const value = m[0].replace(TRAILING_PUNCTUATION, '');
        return isPersonalUrl(value, nameTokens)
          ? { start: m.index, end: m.index + value.length, kind: 'URL', key: urlCore(value), value }
          : null;
      }),
      ...findPhones(text),
    ];
  }

  function redact(text: string): string {
    // the earliest span wins, and of two that start together the longer; an overlapped one is dropped
    const spans = [...known.flatMap((item) => item.spans(text)), ...detect(text)].sort(
      (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
    );
    let out = '';
    let at = 0;
    for (const span of spans) {
      if (span.start < at) {
        continue;
      }
      const placeholder = placeholderFor(span.kind, span.key);
      map[placeholder] ??= canonical.get(placeholder) ?? span.value;
      out += text.slice(at, span.start) + placeholder;
      at = span.end;
    }
    return out + text.slice(at);
  }

  return { redact, map };
}

// Replaces the contact details in one text with placeholders: the values in `info` (case-insensitively;
// name parts as stored, capitalised or in capitals, with or without accents), any email, any phone number the phone library finds (US numbers without a
// country code, and international ones), and URLs that are the applicant's: those in `info`, those on
// profile sites such as LinkedIn and GitHub, and those whose host or path holds a part of the name.
// Other URLs (the company's site, an application link) are left as they are. The same value always gets
// the same placeholder. `map` holds only the placeholders that appear in the returned text.
export function redactContacts(
  text: string,
  info: ContactInfo | null,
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
