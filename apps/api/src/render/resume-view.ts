import type {
  Period,
  ResumeDocument,
  ResumeEntry,
  ResumeSection,
  Unit,
} from '@resumetailor/shared';

// What the template shows, as plain strings: it decides nothing, and nothing in it is read as markup

type Text = { id: string; text: string };
// a line over an entry's units, with a part on its left and one on its right
export type Line = { type: 'head' | 'sub'; left: string | null; right: string | null };
export type Block =
  // the bold line over an entry, and the italic line under it. `further` is set on the line of a title that
  // follows another under the same organisation.
  | ({ further: boolean } & Line)
  | { type: 'text'; id: string; text: string }
  | { type: 'list'; items: Text[] }
  | { type: 'skills'; label: string | null; items: Text[] };

export type ResumeView = {
  name: string;
  contacts: string[];
  sections: { id: string; heading: string; blocks: Block[] }[];
};

const MONTHS = [
  'Jan.',
  'Feb.',
  'Mar.',
  'Apr.',
  'May',
  'Jun.',
  'Jul.',
  'Aug.',
  'Sep.',
  'Oct.',
  'Nov.',
  'Dec.',
];

// YYYY, YYYY-MM or "present"
function date(value: string): string {
  if (value === 'present') {
    return 'Present';
  }
  const [year, month] = value.split('-');
  return month === undefined ? year! : `${MONTHS[Number(month) - 1]} ${year}`;
}

export function formatDates(period: Period | null): string | null {
  const written = [period?.start, period?.end].flatMap((value) => (value ? [date(value)] : []));
  return written.length === 0 ? null : [...new Set(written)].join(' – ');
}

export const contactsOf = ({ header }: ResumeDocument): string[] => [
  ...header.emails,
  ...header.phones,
  ...header.addressLines,
  ...header.urls,
];

// A group of skills is one line, led by the entry's title. With dates it is shown as any other entry.
export const isSkillLine = ({ dates, units }: ResumeEntry): boolean =>
  formatDates(dates) === null &&
  units.length > 0 &&
  units.every(({ kind }) => kind === 'skill_item');

const isEmpty = ({ title, org, dates, units }: ResumeEntry): boolean =>
  title === null && org === null && formatDates(dates) === null && units.length === 0;

// The sections and entries that have something to show
export const shownSections = ({ sections }: ResumeDocument): ResumeSection[] =>
  sections
    .map((section) => ({ ...section, entries: section.entries.filter((e) => !isEmpty(e)) }))
    .filter(({ entries }) => entries.length > 0);

// neighbouring entries of one organisation, which is then named once
export const sharesOrg = (first: ResumeEntry | undefined, second: ResumeEntry): boolean =>
  first !== undefined &&
  second.org !== null &&
  first.org === second.org &&
  !isSkillLine(first) &&
  !isSkillLine(second);

// Longer than this, a word without a break could be wider than the place it stands in
const LONG_WORD = 60;
// A contact detail has the whole width of the page, and a break in it would stay in the text read from the PDF,
// so only one that could not fit gets any
const LONG_CONTACT = 100;
const PIECE = 20;
const graphemes = new Intl.Segmenter();

// The text as it is shown: without characters that are not seen (a soft hyphen would show at a line's end, and a
// mark of direction would turn the text around), and with zero-width spaces where a very long word may be broken
function printed(text: string, longest = LONG_WORD): string {
  return text
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .split(' ')
    .map((word) => {
      if (word.length <= longest) {
        return word;
      }
      const parts = Array.from(graphemes.segment(word), ({ segment }) => segment);
      return parts.map((part, i) => (i > 0 && i % PIECE === 0 ? `\u200b${part}` : part)).join('');
    })
    .join(' ');
}

const optional = (text: string | null) => (text === null ? null : printed(text));
const shown = ({ id, text }: Unit): Text => ({ id, text: printed(text) });

// Bullets and skills that follow each other make one list or line
function unitBlocks(units: Unit[]): Block[] {
  const blocks: Block[] = [];
  for (const unit of units) {
    const last = blocks.at(-1);
    if (unit.kind === 'summary') {
      blocks.push({ type: 'text', ...shown(unit) });
    } else if (unit.kind === 'bullet') {
      if (last?.type === 'list') {
        last.items.push(shown(unit));
      } else {
        blocks.push({ type: 'list', items: [shown(unit)] });
      }
    } else if (last?.type === 'skills') {
      last.items.push(shown(unit));
    } else {
      blocks.push({ type: 'skills', label: null, items: [shown(unit)] });
    }
  }
  return blocks;
}

const row = (type: Line['type'], left: string | null, right: string | null): Line[] =>
  left === null && right === null ? [] : [{ type, left, right }];

// The lines over an entry that is not a line of skills, in the order in which they are shown
export function linesOf(entry: ResumeEntry, previous?: ResumeEntry, next?: ResumeEntry): Line[] {
  const { org, title } = entry;
  const dates = formatDates(entry.dates);
  const continues = sharesOrg(previous, entry);
  if (continues || (next !== undefined && sharesOrg(entry, next))) {
    return [...(continues ? [] : row('head', org, null)), ...row('sub', title, dates)];
  }
  if (org !== null) {
    return [...row('head', org, dates), ...row('sub', title, null)];
  }
  return row('head', title, dates);
}

function entryBlocks(entry: ResumeEntry, previous?: ResumeEntry, next?: ResumeEntry): Block[] {
  if (isSkillLine(entry)) {
    const label = [entry.org, entry.title].filter((part) => part !== null).join(', ');
    const items = entry.units.map(shown);
    return [{ type: 'skills', label: label === '' ? null : printed(label), items }];
  }
  const further = sharesOrg(previous, entry);
  const lines: Block[] = linesOf(entry, previous, next).map(({ type, left, right }) => ({
    type,
    left: optional(left),
    right: optional(right),
    further,
  }));
  return [...lines, ...unitBlocks(entry.units)];
}

export function resumeView(doc: ResumeDocument): ResumeView {
  return {
    name: printed(doc.header.name),
    contacts: contactsOf(doc).map((contact) => printed(contact, LONG_CONTACT)),
    sections: shownSections(doc).map(({ id, heading, entries }) => ({
      id,
      heading: printed(heading.toUpperCase()),
      blocks: entries.flatMap((entry, i) => entryBlocks(entry, entries[i - 1], entries[i + 1])),
    })),
  };
}
