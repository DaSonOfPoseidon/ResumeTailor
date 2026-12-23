import { UNSPACED } from './unspaced.js';

// A letter or digit that a space would separate from the next word
const isWordPart = (char: string | undefined) =>
  char !== undefined && /[\p{L}\p{N}]/u.test(char) && !UNSPACED.test(char);

// "++" and "#" belong to a name: "C" is not found in "C++" or "C#". One "+" means "or more" or "and", and
// either mark before a letter joins two names: "BS+", "Java+Spring".
const cutsName = (last: string | undefined, rest: string) =>
  /\p{L}/u.test(last ?? '') && /^(?:\+\+|#)(?!\p{L})/u.test(rest);

// Where the text holds the quote as whole words, so "Go" is not found in "Google"
export function* findWhole(text: string, quote: string): Generator<number> {
  if (quote === '') {
    return;
  }
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const cutsStart = isWordPart(quote[0]) && isWordPart(text[at - 1]);
    const end = at + quote.length;
    const cutsEnd =
      (isWordPart(quote.at(-1)) && isWordPart(text[end])) ||
      cutsName(quote.at(-1), text.slice(end, end + 4));
    if (!cutsStart && !cutsEnd) {
      yield at;
    }
  }
}

export const contains = (text: string, quote: string) => !findWhole(text, quote).next().done;

// One form of spaces, quotation marks, dashes and width, without invisible characters. The case stays.
export const tidy = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[‘’‚′`]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

// Lower case that keeps every position: the few letters that would grow stay as they are
export const lowered = (text: string) =>
  text.replace(/\p{Lu}/gu, (letter) => {
    const small = letter.toLowerCase();
    return small.length === letter.length ? small : letter;
  });
