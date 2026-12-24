// as many characters of a name as a file name takes
const MAX_NAME = 100;

// The words of a name: what is between its spaces and its marks of punctuation, a hyphen aside
const wordsOf = (name: string) => name.split(/[^\p{L}\p{M}\p{N}-]+/u);

// cut by character, so that none is left in half
const fileName = (words: string[]) => {
  const stem = Array.from(words.filter((word) => /[\p{L}\p{N}]/u.test(word)).join('_'))
    .slice(0, MAX_NAME)
    .join('');
  return stem === '' ? 'Resume.pdf' : `${stem}_Resume.pdf`;
};

// The Content-Disposition of a resume: a download named after the person, such as First_Last_Resume.pdf. The
// plain name is for what reads ASCII only, and leaves out what it can't write so.
export function disposition(name: string): string {
  const plain = wordsOf(name.normalize('NFKD').replace(/\p{M}/gu, '')).map((word) =>
    word.replace(/[^A-Za-z0-9-]/g, ''),
  );
  // letters, marks, digits, "-", "_" and "." are all that is left, and encodeURIComponent writes them safely
  const full = encodeURIComponent(fileName(wordsOf(name)));
  return `attachment; filename="${fileName(plain)}"; filename*=UTF-8''${full}`;
}
