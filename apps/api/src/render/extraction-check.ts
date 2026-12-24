import type { ResumeDocument } from '@resumetailor/shared';
import { runLimited } from '../import/upload.js';
import type { FontStyle } from './glyphs.js';
import { contactsOf, formatDates, isSkillLine, sharesOrg, shownSections } from './resume-view.js';

// `missing` and `outOfOrder` name units, and entries for the lines over their units. `noHeadings` names sections.
export type ExtractionReport = {
  ok: boolean;
  missing: string[];
  outOfOrder: string[];
  noHeadings: string[];
  contactFound: boolean;
};

// whether the font that a text is set in can draw all of it
export type Drawable = (text: string, style: FontStyle) => boolean;

// Text without its spaces and line breaks, so that a line may end anywhere, at a hyphen too, and ligatures as
// their letters. `gaps` has the positions that a space stood before.
function fold(text: string) {
  let letters = '';
  const gaps = new Set<number>();
  // one by one: a match of the whole text would be an array of it
  for (const char of text.normalize('NFKC')) {
    if (/\s/.test(char)) {
      gaps.add(letters.length);
    } else if (!/\p{Default_Ignorable_Code_Point}/u.test(char)) {
      letters += char;
    }
  }
  return { letters, gaps };
}

// a part of a word or of a name such as C++ and C#
const WORD = /[\p{L}\p{N}+#]/u;

type Folded = ReturnType<typeof fold>;

// Where `needle` ends in the text, at or after `from`, and not as a part of a longer word; -1 if nowhere
function endOf({ letters, gaps }: Folded, needle: string, from: number): number {
  for (let at = letters.indexOf(needle, from); at >= 0; at = letters.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    const joined = (edge: number) =>
      edge > 0 &&
      edge < letters.length &&
      !gaps.has(edge) &&
      WORD.test(letters[edge - 1]!) &&
      WORD.test(letters[edge]!);
    if (!joined(at) && !joined(end)) {
      return end;
    }
  }
  return -1;
}

type Part = { text: string; style: FontStyle };

// Looks for the document in the text of its PDF, part by part in the order in which it is shown
export function compareText(
  text: string,
  doc: ResumeDocument,
  drawable: Drawable,
): ExtractionReport {
  const pdf = fold(text);
  let cursor = 0;
  // The parts of one line may be read in any order
  const find = (parts: Part[]): 'found' | 'missing' | 'outOfOrder' => {
    let result: 'found' | 'missing' | 'outOfOrder' = 'found';
    let next = cursor;
    for (const part of parts) {
      const needle = fold(part.text).letters;
      const end = endOf(pdf, needle, cursor);
      if (!drawable(part.text, part.style) || (end < 0 && endOf(pdf, needle, 0) < 0)) {
        result = 'missing';
      } else if (end < 0) {
        result = result === 'missing' ? result : 'outOfOrder';
      } else {
        next = Math.max(next, end);
      }
    }
    cursor = next;
    return result;
  };

  const report: Omit<ExtractionReport, 'ok'> = {
    missing: [],
    outOfOrder: [],
    noHeadings: [],
    contactFound: true,
  };
  const check = (id: string, parts: Part[]) => {
    const result = find(parts);
    if (result !== 'found') {
      report[result].push(id);
    }
  };
  const contact = (value: string, style: FontStyle) => find([{ text: value, style }]) === 'found';
  report.contactFound = [
    contact(doc.header.name, 'bold'),
    ...contactsOf(doc).map((value) => contact(value, 'regular')),
  ].every(Boolean);

  for (const section of shownSections(doc)) {
    if (find([{ text: section.heading.toUpperCase(), style: 'bold' }]) !== 'found') {
      report.noHeadings.push(section.id);
    }
    section.entries.forEach((entry, index) => {
      const org = sharesOrg(section.entries[index - 1], entry) ? null : entry.org;
      // the title is bold where it leads the entry: without an organisation, or as the label of skills
      const leads = entry.org === null || isSkillLine(entry);
      const lines: [string | null, FontStyle][] = [
        [org, 'bold'],
        [entry.title, leads ? 'bold' : 'italic'],
        [formatDates(entry.dates), 'italic'],
      ];
      const parts = lines.flatMap(([line, font]) =>
        line === null ? [] : [{ text: line, style: font }],
      );
      if (parts.length > 0) {
        check(entry.id, parts);
      }
      for (const unit of entry.units) {
        check(unit.id, [{ text: unit.text, style: 'regular' }]);
      }
    });
  }
  const ok =
    report.contactFound &&
    [report.missing, report.outOfOrder, report.noHeadings].every(({ length }) => length === 0);
  return { ok, ...report };
}

// The PDF's text in the order in which the page is drawn, which keeps the hyphen that a line ends on
export async function checkExtraction(
  pdf: Buffer,
  doc: ResumeDocument,
  drawable: Drawable,
): Promise<ExtractionReport> {
  const text = await runLimited('pdftotext', ['-enc', 'UTF-8', '-raw', '-', '-'], pdf);
  return compareText(text, doc, drawable);
}
