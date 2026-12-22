import type { PostingFlag } from '@resumetailor/shared';
import { Parser } from 'htmlparser2';
import { storableText } from '../db/storable.js';
import { findInjection } from './injection.js';

export type NormalizedPosting = { text: string; flags: PostingFlag[] };

const HTML =
  /<\/(?:p|div|span|li|ul|ol|a|b|strong|em|h[1-6]|body|html|section|table|td)\s*>|<(?:br|hr)\s*\/?>/i;
const NOT_CONTENT = new Set(['script', 'style', 'template', 'noscript', 'head', 'svg', 'textarea']);
const INLINE = new Set(
  'a abbr b bdi bdo cite code em font i kbd label mark q s small span strong sub sup u wbr'.split(
    ' ',
  ),
);

type Rgb = [number, number, number];
const NAMED: Record<string, Rgb> = { white: [255, 255, 255], black: [0, 0, 0] };

function parseColor(value: string | undefined): Rgb | null {
  const text = value?.toLowerCase() ?? '';
  const hex = /#([0-9a-f]{6}|[0-9a-f]{3})\b/.exec(text)?.[1];
  if (hex !== undefined) {
    const full = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex;
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as Rgb;
  }
  const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(text);
  if (rgb) {
    return rgb.slice(1, 4).map(Number) as Rgb;
  }
  return NAMED[/\b(?:white|black)\b/.exec(text)?.[0] ?? ''] ?? null;
}

const looksSame = (a: Rgb, b: Rgb) => a.every((channel, i) => Math.abs(channel - b[i]!) < 24);

type Look = { hidden: boolean; color: Rgb; background: Rgb };

// How an element looks, as far as its own attributes tell
function lookOf(name: string, attributes: Record<string, string>, parent: Look): Look {
  const style = new Map(
    (attributes.style ?? '').split(';').map((declaration) => {
      const [property, ...value] = declaration.split(':');
      return [property!.trim().toLowerCase(), value.join(':').trim().toLowerCase()] as const;
    }),
  );
  const zero = (property: string) =>
    /^0(?:\.0+)?(?:[a-z%]+)?(?:\s|$)/.test(style.get(property) ?? '');
  const hidden =
    parent.hidden ||
    NOT_CONTENT.has(name) ||
    'hidden' in attributes ||
    style.get('display')?.startsWith('none') === true ||
    /^(?:hidden|collapse)/.test(style.get('visibility') ?? '') ||
    /^transparent/.test(style.get('color') ?? '') ||
    zero('opacity') ||
    zero('font-size');
  return {
    hidden,
    color: parseColor(style.get('color') ?? attributes.color) ?? parent.color,
    background:
      parseColor(style.get('background-color') ?? style.get('background') ?? attributes.bgcolor) ??
      parent.background,
  };
}

// The text a reader of the page sees, and the text they don't
function readHtml(html: string): { text: string; hidden: string } {
  let text = '';
  let hidden = '';
  const looks: Look[] = [{ hidden: false, color: NAMED.black!, background: NAMED.white! }];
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
      const look = looks.at(-1)!;
      // a line break in the source is no line break on the page
      const shown = data.replace(/\s+/g, ' ');
      if (look.hidden || looksSame(look.color, look.background)) {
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
  /\breasonable accommodations?\b/i,
  /\bE-Verify\b/i,
];

// Sentence by sentence, because a requirement can stand in the same paragraph
function trimBoilerplate(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .filter((sentence) => !BOILERPLATE.some((pattern) => pattern.test(sentence)))
        .join(' '),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Turns a pasted posting, as text or as HTML, into the text that a person would read
export function normalizePosting(raw: string): NormalizedPosting {
  const { text, hidden } = HTML.test(raw) ? readHtml(raw) : { text: raw, hidden: '' };
  const visible = tidy(text);
  return {
    text: trimBoilerplate(visible),
    flags: [...findInjection(visible, false), ...findInjection(tidy(hidden), true)],
  };
}
