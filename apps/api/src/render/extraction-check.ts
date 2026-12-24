import type { ResumeDocument } from '@resumetailor/shared';
import { runLimited } from '../import/upload.js';
import type { FontStyle } from './glyphs.js';
import { contactsOf, isSkillLine, linesOf, shownSections } from './resume-view.js';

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
type Result = 'found' | 'missing' | 'outOfOrder';

// Where the first place of `needle` ends that is at or after `from` and has no letter of another part in it;
// -1 if nowhere. `taken` marks the letters that show a part.
function freeEnd(pdf: Folded, needle: string, from: number, taken: Uint8Array): number {
  let end = endOf(pdf, needle, from);
  while (end >= 0 && taken.subarray(end - needle.length, end).includes(1)) {
    end = endOf(pdf, needle, end - needle.length + 1);
  }
  return end;
}

// Looks for the document in the text of its PDF, line by line in the order in which it is shown
export function compareText(
  text: string,
  doc: ResumeDocument,
  drawable: Drawable,
): ExtractionReport {
  const pdf = fold(text);
  let cursor = 0;
  // what shows one part shows no other
  const taken = new Uint8Array(pdf.letters.length);
  // The parts of one line may be read in any order, but each needs a place of its own
  const find = (parts: Part[]): Result => {
    let result: Result = 'found';
    let next = cursor;
    // the longest first, so that no other takes a place inside it
    const needles = parts.map((part) => ({ ...part, needle: fold(part.text).letters }));
    for (const { text, style, needle } of needles.sort(
      (a, b) => b.needle.length - a.needle.length,
    )) {
      const end = freeEnd(pdf, needle, cursor, taken);
      if (!drawable(text, style) || (end < 0 && freeEnd(pdf, needle, 0, taken) < 0)) {
        result = 'missing';
      } else if (end < 0) {
        result = result === 'missing' ? result : 'outOfOrder';
      } else {
        taken.fill(1, end - needle.length, end);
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
  // the lines of one part of the document, each to be found after the one before
  const check = (id: string, ...lines: Part[][]) => {
    const results = lines.map(find);
    const worst = (['missing', 'outOfOrder'] as const).find((result) => results.includes(result));
    if (worst !== undefined) {
      report[worst].push(id);
    }
  };
  const parts = (style: FontStyle, ...texts: (string | null)[]): Part[] =>
    texts.flatMap((text) => (text === null ? [] : [{ text, style }]));
  const contact = (value: string, style: FontStyle) => find([{ text: value, style }]) === 'found';
  report.contactFound = [
    contact(doc.header.name, 'bold'),
    ...contactsOf(doc).map(({ text }) => contact(text, 'regular')),
  ].every(Boolean);

  for (const section of shownSections(doc)) {
    if (find([{ text: section.heading.toUpperCase(), style: 'bold' }]) !== 'found') {
      report.noHeadings.push(section.id);
    }
    section.entries.forEach((entry, index) => {
      const lines = isSkillLine(entry)
        ? // the label of the skills, which is on their line
          [parts('bold', entry.org, entry.title)]
        : linesOf(entry, section.entries[index - 1], section.entries[index + 1]).map(
            ({ type, left, right }) => parts(type === 'head' ? 'bold' : 'italic', left, right),
          );
      check(entry.id, ...lines);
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
