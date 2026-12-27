import type { DoubleFact } from '@resumetailor/shared';

// Which achievement lines are to be compared with which

// The most lines of each list of one call, and the most characters of the first: with the longest lines there
// are, one call still fits the context that the README gives a local model
const MAX_FIRST = 30;
const MAX_SECOND = 10;
const MAX_FIRST_CHARS = 12_000;

export type Line = DoubleFact & {
  containerId: string;
  // the revision that is shown, which a comparison is of
  revisionId: string;
  text: string;
  // where the line came from: an imported file, or the user
  source: string;
};
export type Call = { first: Line[]; second: Line[] };

// one key for two ids, in either order
export const pairKey = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);

// the lines in runs of at most `count`, and of at most `characters` in all
function parts(lines: Line[], count: number, characters = Infinity): Line[][] {
  const runs: Line[][] = [];
  let length = 0;
  for (const line of lines) {
    const run = runs.at(-1);
    if (run && run.length < count && length + line.text.length <= characters) {
      run.push(line);
      length += line.text.length;
    } else {
      runs.push([line]);
      length = line.text.length;
    }
  }
  return runs;
}

const groupedBy = <T>(items: T[], key: (item: T) => string): T[][] => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  }
  return [...groups.values()];
};

// The calls that are still to be made: for each job or project, the lines of each further source against those
// of the sources before it. `lines` are given the oldest first, and `done` says which pairs are compared.
export function callsFor(lines: Line[], done: (first: Line, second: Line) => boolean): Call[] {
  return groupedBy(lines, ({ containerId }) => containerId).flatMap((own) => {
    const sources = groupedBy(own, ({ source }) => source);
    return sources.slice(1).flatMap((later, at) => {
      const earlier = sources.slice(0, at + 1).flat();
      return parts(earlier, MAX_FIRST, MAX_FIRST_CHARS).flatMap((first) =>
        parts(later, MAX_SECOND).flatMap((part) => {
          const second = part.filter((line) => first.some((other) => !done(other, line)));
          return second.length === 0 ? [] : [{ first, second }];
        }),
      );
    });
  });
}
