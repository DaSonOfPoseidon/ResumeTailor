import type {
  PostingAnalysis,
  Requirement,
  RequirementGroup,
  RequirementPlace,
} from '@resumetailor/shared';
import { type SkillEntry, termIndex } from '../scoring/terms.js';

// how many requirements one call sorts
export const SORT_BATCH = 20;

export type Placement = { groupId: string } & NonNullable<RequirementGroup['sorted']>;

const SHOWN_KINDS: readonly Requirement['kind'][] = ['degree', 'certification', 'years'];

// A term that names a degree, a diploma, a certification, or a commercial or professional license. A "high
// degree of" something and a birth certificate are none of these.
const CREDENTIALS = [
  /\bdegree\b(?!\s+of\b)/i,
  /\b(?:diploma|ged|cdl|certified|certifications?)\b/i,
  /(?<!\bbirth )\bcertificates?\b/i,
  /\b(?:commercial|professional)\b[\w\s'’()/-]{0,40}?\blicen[cs](?:es?|ed|ure)\b/i,
];

// What code decides without a model: the groups with a requirement that only a resume shows, which are on
// the resume as a whole. The others that are not sorted yet are `open`, for the model.
export function sortByCode(
  groups: readonly RequirementGroup[],
  skills: readonly SkillEntry[],
): { decided: Placement[]; open: RequirementGroup[] } {
  const canonical = termIndex(skills);
  const known = new Set(skills.map((skill) => canonical(skill.canonical)));
  // a number of years is asked of experience, whatever the requirement is called
  const isShown = ({ kind, term, minYears }: Requirement) =>
    SHOWN_KINDS.includes(kind) ||
    minYears !== null ||
    CREDENTIALS.some((pattern) => pattern.test(term)) ||
    known.has(canonical(term));
  const unsorted = groups.filter(({ sorted }) => sorted === undefined);
  return {
    decided: unsorted
      .filter(({ items }) => items.some(isShown))
      .map(({ id }): Placement => ({ groupId: id, place: 'resume', by: 'code' })),
    open: unsorted.filter(({ items }) => !items.some(isShown)),
  };
}

// The requirements of the groups as the model is asked about them
export function batchesOf(groups: readonly RequirementGroup[]): Requirement[][] {
  const items = groups.flatMap((group) => group.items);
  const batches: Requirement[][] = [];
  for (let at = 0; at < items.length; at += SORT_BATCH) {
    batches.push(items.slice(at, at + SORT_BATCH));
  }
  return batches;
}

// one row for each requirement, named by its number in the batch
export const sortingInput = (batch: readonly Requirement[]) => ({
  requirements: batch.map(({ term }, at) => ({ ref: at + 1, term })),
});

// What a reply says of each requirement of its batch, by id. A ref that was not sent is ignored, and one that
// is named with two different places has no answer.
export function placesOfReply(
  batch: readonly Requirement[],
  reply: readonly { ref: number; group: RequirementPlace }[],
): Map<string, RequirementPlace> {
  const places = new Map<number, Set<RequirementPlace>>();
  for (const { ref, group } of reply) {
    places.set(ref, (places.get(ref) ?? new Set()).add(group));
  }
  return new Map(
    batch.flatMap(({ id }, at): [string, RequirementPlace][] => {
      const [place, ...others] = places.get(at + 1) ?? [];
      return place !== undefined && others.length === 0 ? [[id, place]] : [];
    }),
  );
}

// A choice moves as a whole: to the resume if one side belongs there, else to the form if one does
const ORDER: readonly RequirementPlace[] = ['resume', 'form', 'assumed'];

// Where the model's answers put the groups. One with a requirement that got none stays unsorted. A hard
// requirement is never assumed, whatever the model says: without it an application is not considered, so it
// has to be asked about. Code puts such a group on the resume.
export function placesFrom(
  groups: readonly RequirementGroup[],
  answers: ReadonlyMap<string, RequirementPlace>,
): Placement[] {
  return groups.flatMap(({ id, items }): Placement[] => {
    const places = items.flatMap((item) => answers.get(item.id) ?? []);
    if (places.length < items.length) {
      return [];
    }
    const place = ORDER.find((candidate) => places.includes(candidate))!;
    return place === 'assumed' && items.some(({ hard }) => hard)
      ? [{ groupId: id, place: 'resume', by: 'code' }]
      : [{ groupId: id, place, by: 'model' }];
  });
}

// The analysis with the places in it. A group that is sorted by now keeps its place: the user may have moved
// it since the sorting started.
export function withPlaces(
  analysis: PostingAnalysis,
  placements: readonly Placement[],
): PostingAnalysis {
  const given = new Map(placements.map(({ groupId, place, by }) => [groupId, { place, by }]));
  return {
    ...analysis,
    groups: analysis.groups.map((group) => {
      const sorted = given.get(group.id);
      return group.sorted === undefined && sorted ? { ...group, sorted } : group;
    }),
  };
}
