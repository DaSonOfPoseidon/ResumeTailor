import type { ContactInfo } from '@resumetailor/shared';
import { searchPhoneNumbersInText } from 'libphonenumber-js';
import { storableText } from '../db/storable.js';

// Contact details stand at the top of a resume. Only that much is searched, and only so much of a line,
// because the text is not trusted to be a resume.
const TOP_LINES = 15;
const LINE_LENGTH = 300;

const EMAIL = /(?<![\w.%+-])[\w.%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const URL =
  /(?<![\w@./-])(?:https?:\/\/[^\s|•·,;]+|(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|me|co|edu|info)(?:\/[^\s|•·,;]*)?)(?![\w@])/gi;
// A whole value that is a link without its scheme: a host with a dot, and one of the endings above or a path.
// An email has its "@" where the host is.
const BARE_LINK =
  /^(?:[a-z0-9-]+\.)+(?:(?:com|org|net|io|dev|me|co|edu|info)(?:\/\S*)?|[a-z]{2,}\/\S*)$/i;
// what a profile link may hold (ConfirmedContact)
const LINK_LENGTH = 500;
const SEPARATOR = /\s*[|•·●▪–—]\s*|\s{3,}|\t+/;
// Technologies that read like a domain
const NOT_LINKS = new Set(['asp.net', 'ado.net', 'vb.net', 'ml.net', 'socket.io']);
// "Springfield, IL" or "Toronto, ON", with or without a postal code or a street before it
const ADDRESS =
  /^((?:[^,]{1,80},\s*){1,3})([A-Z]{2})(?:\s+(?:\d{5}(?:-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d))?$/;
const REGIONS = new Set(
  (
    'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND ' +
    'OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR AB BC MB NB NL NS NT NU ON PE QC SK YT UK US'
  ).split(' '),
);
// Countries written after a region, as in "Melbourne, Victoria, AU". Only some whose letters seldom stand for a
// skill or a credential are listed: not IT, SE or AE.
const COUNTRIES = new Set('AU BR CH DK FR HK JP KR NZ SG ZA'.split(' '));
const STREET =
  /^\d{1,6}\s+\S.{1,60}\b(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|boulevard|blvd|court|ct|way|place|pl)\b\.?/i;
const HEADINGS = new Set(['resume', 'résumé', 'curriculum vitae', 'cv', 'contact', 'summary']);

const unique = (values: string[]) => [...new Set(values)];

// Two to five words that each start with a capital
function isName(line: string): boolean {
  const words = line.split(/\s+/);
  return (
    words.length >= 2 &&
    words.length <= 5 &&
    line.length <= 80 &&
    !HEADINGS.has(line.toLowerCase()) &&
    words.every((word) => /^\p{Lu}[\p{L}\p{M}'’.,-]*$/u.test(word))
  );
}

// Any two capitals after a comma are taken for a place, because a wrong guess is easier to notice than a missing
// one. Only a list of single words, such as skills, must end in a known region or country.
function isAddress(part: string): boolean {
  const [, before, region] = ADDRESS.exec(part) ?? [];
  const isPlace =
    before !== undefined &&
    (before.split(',').length === 2 ||
      /[^,\s]\s+[^,\s]/.test(before) ||
      REGIONS.has(region!) ||
      COUNTRIES.has(region!));
  return isPlace || STREET.test(part);
}

// A guess at the contact details, for the user to correct before anything is sent to a model
export function detectContact(text: string): ContactInfo {
  const lines = text
    .split('\n')
    .map((line) => storableText(line.trim().slice(0, LINE_LENGTH)))
    .filter((line) => line !== '')
    .slice(0, TOP_LINES);
  const all = lines.join('\n');
  const emails = unique(all.match(EMAIL) ?? []);
  const phones = unique(
    lines.flatMap((line) =>
      [...searchPhoneNumbersInText(line, 'US')].map(({ startsAt, endsAt }) =>
        line.slice(startsAt, endsAt),
      ),
    ),
  );
  const parts = lines.flatMap((line) => line.split(SEPARATOR)).map((part) => part.trim());
  const places = parts.filter(isAddress);
  // "Robin Sample, RN" is a name, and "Robin Sample, MD" is one if another line gives the place
  const isTitled = (part: string) =>
    /^[^\s,]+\s[^,]+,\s*[A-Z]{2}$/.test(part) &&
    (!REGIONS.has(part.slice(-2)) || places.some((place) => place !== part));
  const name = lines
    .slice(0, 5)
    .map((line) => line.split(SEPARATOR)[0]!)
    .find((part) => isName(part) && (!isAddress(part) || isTitled(part)));
  // what could be the place too stays in both lists
  const addressLines = unique(
    places.filter((part) => part !== name || REGIONS.has(part.slice(-2))),
  );
  return {
    ...(name !== undefined && { name }),
    emails,
    phones,
    addressLines,
    urls: unique(
      (all.match(URL) ?? [])
        .map((url) => url.replace(/[.)]+$/, ''))
        .filter((url) => !NOT_LINKS.has(url.toLowerCase())),
    ),
  };
}

// "linkedin.com/in/x" is a link too, and is kept as one that can be followed
export function withScheme(link: string): string {
  const full = `https://${link}`;
  return full.length <= LINK_LENGTH && BARE_LINK.test(link) ? full : link;
}
