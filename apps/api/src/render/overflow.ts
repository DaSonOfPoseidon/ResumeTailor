// The page that a part of the document ends on: a heading or the lines over an entry have no unit
export type Mark = { section: string; unit: string | null; page: number };

// The first section that doesn't fit, and every unit that doesn't
export type Overflow = { sectionId: string; unitIds: string[] } | null;

// `marks` are in the order of the document
export function findOverflow(marks: Mark[], pageCount: number, pageTarget: number): Overflow {
  if (pageCount <= pageTarget) {
    return null;
  }
  const past = marks.filter(({ page }) => page > pageTarget);
  const first = past[0] ?? marks.at(-1);
  if (first === undefined) {
    return null;
  }
  return {
    sectionId: first.section,
    unitIds: past.flatMap(({ unit }) => (unit === null ? [] : [unit])),
  };
}
