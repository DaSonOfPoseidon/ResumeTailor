import type { ContactInfo } from '@resumetailor/shared';
import { searchPhoneNumbersInText } from 'libphonenumber-js';

// Contact details stand at the top of a resume. Only that much is searched, and only so much of a line,
// because the text is not trusted to be a resume.
const TOP_LINES = 15;
const LINE_LENGTH = 300;

const EMAIL = /(?<![\w.%+-])[\w.%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const URL =
  /(?<![\w@./-])(?:https?:\/\/[^\s|•·,;]+|(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|me|co|edu|info)(?:\/[^\s|•·,;]*)?)(?![\w@])/gi;
const SEPARATOR = /\s*[|•·●▪–—]\s*|\s{3,}|\t+/;
// "Springfield, IL" with or without a ZIP code, and with or without a street before it
const ADDRESS = /^(?:[^,]{1,80},\s*){1,3}[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/;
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

// A guess at the contact details, for the user to correct before anything is sent to a model
export function detectContact(text: string): ContactInfo {
  const lines = text
    .split('\n')
    .map((line) => line.trim().slice(0, LINE_LENGTH))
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
  const addressLines = unique(
    lines
      .flatMap((line) => line.split(SEPARATOR))
      .map((part) => part.trim())
      .filter((part) => ADDRESS.test(part) || STREET.test(part)),
  );
  // an address with a street has a comma and digits, so it is never a name
  const name = lines
    .slice(0, 5)
    .flatMap((line) => line.split(SEPARATOR).slice(0, 1))
    .find((part) => isName(part) && !addressLines.includes(part));
  return {
    ...(name !== undefined && { name }),
    emails,
    phones,
    addressLines,
    urls: unique((all.match(URL) ?? []).map((url) => url.replace(/[.)]+$/, ''))),
  };
}
