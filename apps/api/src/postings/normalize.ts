import type { PostingFlag } from '@resumetailor/shared';
import { Parser } from 'htmlparser2';
import { storableText } from '../db/storable.js';
import { findInjection } from './injection.js';

export type NormalizedPosting = { text: string; flags: PostingFlag[] };

// The source of a page starts with a tag. A text about HTML only mentions some.
const isHtml = (raw: string) =>
  /^\s*<(?:!doctype|!--|[a-z][a-z0-9]*[\s/>])/i.test(raw) ||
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

// The first color in a style's value. Text of a color that isn't known counts as visible.
function parseColor(value: string | undefined): Rgb | 'transparent' | null {
  const text = value?.toLowerCase() ?? '';
  const hex = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/.exec(text)?.[1];
  if (hex !== undefined) {
    const full = hex.length < 6 ? hex.replace(/./g, '$&$&') : hex;
    const [red, green, blue, alpha = 255] = [0, 2, 4, 6]
      .filter((at) => at < full.length)
      .map((at) => parseInt(full.slice(at, at + 2), 16));
    return alpha < 26 ? 'transparent' : [red!, green!, blue!];
  }
  const [, model, inner] = /(rgb|hsl)a?\(([^)]*)\)/.exec(text) ?? [];
  if (inner !== undefined) {
    const parts = inner.split(/[\s,/]+/).filter(Boolean);
    const [one = 0, two = 0, three = 0] = parts.map(parseFloat);
    const alpha = parseFloat(parts[3] ?? '1') / (parts[3]?.endsWith('%') ? 100 : 1);
    if (alpha < 0.1) {
      return 'transparent';
    }
    if (model === 'rgb') {
      return [one, two, three];
    }
    return three >= 97 ? WHITE : three <= 3 ? BLACK : null;
  }
  const name = /\b(?:white|black|transparent)\b/.exec(text)?.[0];
  return name === 'white' ? WHITE : name === 'black' ? BLACK : name ? 'transparent' : null;
}

const looksSame = (a: Rgb, b: Rgb) => a.every((channel, i) => Math.abs(channel - b[i]!) < 24);

type Look = {
  // hidden with everything in it
  gone: boolean;
  // hidden unless an inner element sets it again
  invisible: boolean;
  tiny: boolean;
  color: Rgb | 'transparent';
  background: Rgb;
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

// How an element looks, as far as its own attributes tell
function lookOf(name: string, attributes: Record<string, string>, parent: Look): Look {
  const style = new Map(
    (attributes.style ?? '').split(';').map((declaration) => {
      const [property, ...value] = declaration.split(':');
      return [property!.trim().toLowerCase(), value.join(':').trim().toLowerCase()] as const;
    }),
  );
  const isZero = (value: string) => /^0(?:\.0+)?(?:[a-z%]+)?(?:\s|$)/.test(value);
  const size = style.get('font-size');
  const visibility = style.get('visibility');
  const background = parseColor(
    style.get('background-color') ?? style.get('background') ?? attributes.bgcolor,
  );
  return {
    gone:
      parent.gone ||
      NOT_CONTENT.has(name) ||
      'hidden' in attributes ||
      style.get('display')?.startsWith('none') === true ||
      isZero(style.get('opacity') ?? ''),
    invisible: visibility ? !visibility.startsWith('visible') : parent.invisible,
    // a size relative to nothing is still nothing
    tiny: size ? isZero(size) || (parent.tiny && /^[\d.]+(?:em|%)/.test(size)) : parent.tiny,
    color: parseColor(style.get('color') ?? attributes.color) ?? parent.color,
    // the parent shows through a transparent background
    background:
      background === null || background === 'transparent' ? parent.background : background,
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

// Statements that every posting has and that ask nothing of the applicant
const BOILERPLATE = [
  /\bequal[- ](?:employment[- ])?opportunity\b/i,
  /\b(?:without regard to|regardless of|on the basis of)\b.{0,80}\b(?:race|colou?r|religion|sex|gender|age|national origin)\b/i,
];

// Sentence by sentence, because a requirement can stand in the same paragraph
function trimBoilerplate(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .filter(
          (sentence) =>
            /\b(?:must|required?|requires)\b/i.test(sentence) ||
            !BOILERPLATE.some((pattern) => pattern.test(sentence)),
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
