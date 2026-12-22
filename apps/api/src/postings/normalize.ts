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
const NOT_CONTENT = new Set(['script', 'style', 'template', 'noscript', 'head', 'svg', 'textarea']);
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
    return alpha < 26 ? 'transparent' : [red!, green!, blue!];
  }
  const [, model, inner] = /(rgb|hsl)a?\(([^)]*)\)/.exec(value) ?? [];
  if (inner !== undefined) {
    const parts = inner.split(/[\s,/]+/).filter(Boolean);
    const [one, two, three] = parts.map(parseFloat);
    if (parts[3] !== undefined && fraction(parts[3]) < 0.1) {
      return 'transparent';
    }
    if (model === 'rgb') {
      return parts.length < 3 || parts[0]!.endsWith('%') ? 'unknown' : [one!, two!, three!];
    }
    return three! >= 97 ? WHITE : three! <= 3 ? BLACK : 'unknown';
  }
  const name = /(?:^|\s)(white|black|transparent)(?=\s|$)/.exec(value)?.[1];
  return name === 'white' ? WHITE : name === 'black' ? BLACK : name ? 'transparent' : 'unknown';
}

// "0.5" and "50%"
const fraction = (value: string) => parseFloat(value) / (value.endsWith('%') ? 100 : 1);

const looksSame = (a: Color, b: Color) =>
  Array.isArray(a) && Array.isArray(b) && a.every((channel, i) => Math.abs(channel - b[i]!) < 24);

type Look = {
  // hidden with everything in it
  gone: boolean;
  // hidden unless an inner element sets it again
  invisible: boolean;
  tiny: boolean;
  color: Color;
  background: Color;
};
const PLAIN: Look = {
  gone: false,
  invisible: false,
  tiny: false,
  color: BLACK,
  background: WHITE,
};
const isHidden = ({ gone, invisible, tiny, color, background }: Look) =>
  gone || invisible || tiny || color === 'transparent' || looksSame(color, background);

const MAX_STYLE = 2_000;
const INHERITED = /^(?:inherit|unset|revert|currentcolor)/;
const OFF_SCREEN = ['left', 'top', 'text-indent', 'margin-left', 'margin-top'];

// How an element looks, as far as its own attributes tell
function lookOf(name: string, attributes: Record<string, string>, parent: Look): Look {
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
  const painted = background === undefined ? 'transparent' : parseColor(background);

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
    gone:
      parent.gone ||
      NOT_CONTENT.has(name) ||
      'hidden' in attributes ||
      style.get('display')?.startsWith('none') === true ||
      fraction(style.get('opacity') || '1') < 0.05 ||
      OFF_SCREEN.some((side) => /^-\d{3,}(?:\.\d+)?(?:px|em|rem|vw)/.test(style.get(side) ?? '')),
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
  const looks: Look[] = [PLAIN];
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
      const shown = data.replace(/\s+/g, ' ');
      if (isHidden(looks.at(-1)!)) {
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

// What employers say about themselves in every posting
const BOILERPLATE = [
  /\bequal[- ](?:employment[- ])?opportunity(?:\/\S+| and affirmative action)? (?:employer|workplace)\b/i,
  /\b(?:applicants|candidates|employment|hiring)\b.{0,120}\b(?:without regard to|regardless of)\b.{0,80}\b(?:race|colou?r|religion|sex|gender|age|national origin)\b/i,
];
// Words with which a sentence can ask for something besides
const ASKS =
  /\b(?:must|required?|requires|need|needs|should|experienced?|knowledge|expertise|familiar\w*|understanding|ability|able|skills?|degree)\b/i;

// Sentence by sentence, because a requirement can stand in the same paragraph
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
