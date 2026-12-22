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

type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

type Color = Rgb | 'transparent' | 'unknown';

// The color in a style's value. Whatever can't be read for certain is "unknown", and hides nothing: a lost
// requirement does more harm than a hidden sentence that is read.
function parseColor(value: string): Color {
  if (/(?:url|gradient|var)\(/.test(value)) {
    return 'unknown';
  }
  const hex = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/.exec(value)?.[1];
  if (hex !== undefined) {
    const full = hex.length < 6 ? hex.replace(/./g, '$&$&') : hex;
    const [red, green, blue, alpha = 255] = [0, 2, 4, 6]
      .filter((at) => at < full.length)
      .map((at) => parseInt(full.slice(at, at + 2), 16));
    return see(alpha / 255) ?? [red!, green!, blue!];
  }
  const [, model, inner] = /(rgb|hsl)a?\(([^)]*)\)/.exec(value) ?? [];
  if (inner !== undefined) {
    const parts = inner.split(/[\s,/]+/).filter(Boolean);
    const [one, two, three] = parts.map(parseFloat);
    const through = see(fraction(parts[3] ?? '1'));
    if (through) {
      return through;
    }
    if (model === 'rgb') {
      return parts.length < 3 || parts[0]!.endsWith('%') ? 'unknown' : [one!, two!, three!];
    }
    return three! >= 97 ? WHITE : three! <= 3 ? BLACK : 'unknown';
  }
  const name = /(?:^|\s)(white|black|transparent)(?=\s|$)/.exec(value)?.[1];
  return name === 'white' ? WHITE : name === 'black' ? BLACK : name ? 'transparent' : 'unknown';
}

// What shows through a color depends on what is behind it
const see = (alpha: number) => (alpha < 0.1 ? 'transparent' : alpha < 0.95 ? 'unknown' : null);

// "0.5" and "50%"
const fraction = (value: string) => parseFloat(value) / (value.endsWith('%') ? 100 : 1);

const looksSame = (a: Color, b: Color) =>
  Array.isArray(a) && Array.isArray(b) && a.every((channel, i) => Math.abs(channel - b[i]!) < 24);

type Look = {
  // code of the page, which is neither shown nor hidden text
  code: boolean;
  // hidden with everything in it
  gone: boolean;
  // hidden unless an inner element sets it again
  invisible: boolean;
  tiny: boolean;
  color: Color;
  background: Color;
};
const PLAIN: Look = {
  code: false,
  gone: false,
  invisible: false,
  tiny: false,
  color: BLACK,
  background: WHITE,
};
const isHidden = ({ gone, invisible, tiny, color, background }: Look) =>
  gone ||
  invisible ||
  tiny ||
  // transparent letters can let a picture through
  (color === 'transparent' && background !== 'unknown') ||
  looksSame(color, background);

const MAX_STYLE = 2_000;
const INHERITED = /^(?:inherit|unset|revert|currentcolor)/;

// So far away that it can't be on any screen. Layouts shift things too, but by less.
const isFar = (value: string | undefined) => /^-(?:\d{4,}px|\d{3,}r?em)/.test(value ?? '');

// How an element looks, as far as its own attributes tell
function lookOf(name: string, attributes: Record<string, string>, outer: Look): Look {
  // a class or an id can stand for any style, so what is inherited is no longer certain
  const parent: Look =
    'class' in attributes || 'id' in attributes
      ? {
          code: outer.code,
          gone: outer.gone,
          invisible: false,
          tiny: false,
          color: 'unknown',
          background: 'unknown',
        }
      : outer;
  const style = new Map(
    (attributes.style ?? '')
      .slice(0, MAX_STYLE)
      .toLowerCase()
      .split(';')
      .map((declaration) => {
        const [property, ...value] = declaration.split(':');
        return [property!.trim(), value.join(':').replace('!important', '').trim()] as const;
      }),
  );
  // a value that is taken from the parent is the same as none
  const own = (value: string | undefined) =>
    value === undefined || value === '' || INHERITED.test(value) ? undefined : value;

  const visibility = own(style.get('visibility'));
  const color = own(style.get('color') ?? attributes.color?.toLowerCase());
  const background = own(
    style.get('background-color') ?? style.get('background') ?? attributes.bgcolor?.toLowerCase(),
  );
  const image = own(style.get('background-image') ?? attributes.background);
  const painted =
    image !== undefined && image !== 'none'
      ? 'unknown'
      : background === undefined
        ? 'transparent'
        : parseColor(background);

  const size = own(style.get('font-size'));
  const [, amount = '', unit = ''] = /^([\d.]+)([a-z%]*)/.exec(size ?? '') ?? [];
  // a share of nothing is still nothing
  const isShare = unit === 'em' || unit === '%';
  const isTiny =
    amount !== '' &&
    (Number(amount) === 0 ||
      (['px', 'pt'].includes(unit) && Number(amount) < 2) ||
      (isShare && parent.tiny));
  return {
    code: parent.code || NOT_CONTENT.has(name),
    gone:
      parent.gone ||
      'hidden' in attributes ||
      style.get('display')?.startsWith('none') === true ||
      fraction(style.get('opacity') || '1') < 0.05 ||
      isFar(style.get('text-indent')) ||
      isFar(style.get('margin-left')) ||
      (/^(?:absolute|fixed)/.test(style.get('position') ?? '') &&
        (isFar(style.get('left')) || isFar(style.get('top')))),
    invisible: visibility ? /^(?:hidden|collapse)/.test(visibility) : parent.invisible,
    tiny: size ? isTiny : parent.tiny,
    color: color === undefined ? parent.color : parseColor(color),
    // the parent shows through a transparent background
    background: painted === 'transparent' ? parent.background : painted,
  };
}

// The text a reader of the page sees, and the text they don't
function readHtml(html: string): { text: string; hidden: string } {
  let text = '';
  let hidden = '';
  // a stylesheet is not read, so with one the page may have any background
  const isStyled = /<(?:style|link)\b/i.test(html);
  const looks: Look[] = [{ ...PLAIN, background: isStyled ? 'unknown' : WHITE }];
  const breakLine = (name: string) => {
    if (!INLINE.has(name)) {
      text += '\n';
      hidden += '\n';
    }
  };
  const parser = new Parser({
    onopentag(name, attributes) {
      breakLine(name);
      looks.push(lookOf(name, attributes, looks.at(-1)!));
    },
    ontext(data) {
      // a line break in the source is no line break on the page
      const shown = data.replace(INVISIBLE, '').replace(/\s+/g, ' ');
      const look = looks.at(-1)!;
      if (look.code) {
        return;
      }
      if (isHidden(look)) {
        hidden += shown;
      } else {
        text += shown;
      }
    },
    onclosetag(name) {
      looks.pop();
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
  /^(?:(?:we|[\p{L}\p{N}.&' -]{1,60}) (?:is|are) (?:proud to be )?)?(?:an? )?equal (?:employment )?opportunity employer[.!]?$/iu,
  new RegExp(
    `^(?:all )?(?:qualified )?(?:applicants|candidates) (?:are considered|will be considered|will receive consideration)(?: for employment)? (?:without regard to|regardless of) (?:(?:${GROUNDS})(?:[,/ ]+|(?=[.!]?$)))+[.!]?$`,
    'i',
  ),
];
const ASKS = /\b(?:and we|you|must|required?|requires|needs?|hold|holders?)\b/i;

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
