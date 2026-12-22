// Scripts that put no spaces between words (or, in Korean, write particles onto one): a name or a quoted word
// there may touch other letters
export const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
