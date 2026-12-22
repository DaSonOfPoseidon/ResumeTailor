export type SkillEntry = { canonical: string; synonyms: string[] };

// "Node.JS " and "node.js" are one term. "C", "C++" and "C#" are not.
const plain = (term: string) =>
  term
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'(]+|[\s"'.,;:)]+$/g, '');

// Gives every name of a skill one form
export function termIndex(skills: readonly SkillEntry[]): (term: string) => string {
  const known = new Map<string, string>();
  for (const { canonical, synonyms } of skills) {
    for (const name of [canonical, ...synonyms]) {
      known.set(plain(name), plain(canonical));
    }
  }
  return (term) => known.get(plain(term)) ?? plain(term);
}
