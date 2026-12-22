import type { PostingFlag } from '@resumetailor/shared';
import { Parser } from 'htmlparser2';
import { storableText } from '../db/storable.js';
import { findInjection } from './injection.js';

export type NormalizedPosting = { text: string; flags: PostingFlag[] };

// The source of a page starts with a tag or gives one attributes. A text about HTML only mentions some.
const isHtml = (raw: string) =>
  /^\s*<(?:!doctype|!--|[a-z][a-z0-9]*[\s/>])/i.test(raw) ||
  /<[a-z][a-z0-9]*\s+(?:[a-z-]+\s*=|hidden\b)/i.test(raw) ||
  (raw.match(/<\/(?:p|div|span|li|ul|ol|strong|h[1-6]|td)>/gi)?.length ?? 0) >= 3;
const NOT_CONTENT = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'title',
  'svg',
  'textarea',
]);
const INLINE = new Set(
  'a abbr b bdi bdo cite code em font i kbd label mark q s small span strong sub sup u wbr'.split(
    ' ',
  ),
);

// The code of the page is neither shown nor hidden text, and hidden text takes everything inside it along
type State = 'shown' | 'hidden' | 'code';

// Whether an inline style declares "display: none". The last declaration counts, unless an earlier one is
// "!important". A comment that is never closed runs to the end of the style.
function isDisplayNone(style: string): boolean {
  let display = '';
  let isImportant = false;
  for (const declaration of style.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ').split(';')) {
    const [property, ...rest] = declaration.toLowerCase().split(':');
    const value = rest.join(':');
    const important = /!\s*important/.test(value);
    const own = value.replace(/!\s*important/, '').trim();
    if (property!.trim() === 'display' && own !== '' && (important || !isImportant)) {
      display = own;
      isImportant = important;
    }
  }
  return display === 'none';
}

// Only what the element's own markup proves. Color, size and position depend on stylesheets that a pasted
// source doesn't have, and a lost requirement does more harm than a hidden sentence that is read.
function stateOf(name: string, attributes: Record<string, string>, outer: State): State {
  if (outer === 'code' || NOT_CONTENT.has(name)) {
    return 'code';
  }
  return outer === 'hidden' || 'hidden' in attributes || isDisplayNone(attributes.style ?? '')
    ? 'hidden'
    : 'shown';
}

// The text a reader of the page sees, and the text they don't
function readHtml(html: string): { text: string; hidden: string } {
  let text = '';
  let hidden = '';
  const states: State[] = ['shown'];
  let preformatted = 0;
  const breakLine = (name: string) => {
    if (!INLINE.has(name)) {
      text += '\n';
      hidden += '\n';
    }
  };
  const parser = new Parser({
    onopentag(name, attributes) {
      breakLine(name);
      states.push(stateOf(name, attributes, states.at(-1)!));
      preformatted += name === 'pre' ? 1 : 0;
    },
    ontext(data) {
      // a line break in the source is no line break on the page, except in preformatted text
      const clean = data.replace(INVISIBLE, '');
      const shown = preformatted > 0 ? clean : clean.replace(/\s+/g, ' ');
      const state = states.at(-1)!;
      if (state === 'shown') {
        text += shown;
      } else if (state === 'hidden') {
        hidden += shown;
      }
    },
    onclosetag(name) {
      states.pop();
      preformatted -= name === 'pre' ? 1 : 0;
      breakLine(name);
    },
  });
  parser.end(html);
  return { text, hidden };
}

// Format characters, which include zero-width ones, and other letters that show nothing
const INVISIBLE = /\u034f|\u17b4|\u17b5|[\p{Cf}\u115f\u1160\u2800\u3164\uffa0]/gu;

const tidy = (text: string) =>
  storableText(text)
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[^\P{Cc}\n]/gu, '')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

// What employers say about themselves in every posting. Only a whole sentence of a known form is removed: one
// that is kept does no harm, and one that asked for something would be lost.
// Single words, so that there is only one way to match a list of them
const GROUNDS =
  'race|colou?r|religion|creed|sex|sexual|orientation|gender|identity|expression|national|origin|ancestry|' +
  'citizenship|age|disability|protected|veteran|marital|status|pregnancy|genetic|information|or|and|their|any|' +
  'other|legally|characteristics?';
const BOILERPLATE = [
  // a name with "and" in it is kept, since what stands before the "and" may be asked for
  /^(?:(?:we|(?:(?!\band\b)[\p{L}\p{N}.&' -]){1,60}) (?:is|are) (?:proud to be )?)?(?:an? )?equal (?:employment )?opportunity employer[.!]?$/iu,
  new RegExp(
    `^(?:all )?(?:qualified )?(?:applicants|candidates) (?:are considered|will be considered|will receive consideration)(?: for employment)? (?:without regard to|regardless of) (?:(?:${GROUNDS})(?:[,/ ]+|(?=[.!]?$)))+[.!]?$`,
    'i',
  ),
];
const ASKS = /\b(?:and we|you|must|preferred|plus|required?|requires|needs?|hold|holders?)\b/i;

function trimBoilerplate(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .filter(
          (sentence) =>
            ASKS.test(sentence) || !BOILERPLATE.some((pattern) => pattern.test(sentence)),
        )
        .join(' '),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Turns a pasted posting, as text or as HTML, into the text that a person would read
export function normalizePosting(raw: string): NormalizedPosting {
  const { text, hidden } = isHtml(raw) ? readHtml(raw) : { text: raw, hidden: '' };
  const visible = tidy(text);
  return {
    text: trimBoilerplate(visible),
    flags: [...findInjection(visible, false), ...findInjection(tidy(hidden), true)],
  };
}
