import { randomUUID } from 'node:crypto';
import {
  MAX_SECTION_ENTRIES,
  type ConfirmedContact,
  type ResumeDocument,
  type ResumeEntry,
  type ResumeSection,
} from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { monthNow } from '../scoring/experience.js';
import { isValid } from '../scoring/settle.js';
import { entryHeading } from '../truth/code-checks.js';

// The entries of a draft, which code makes from the record

// the sections that are headed by a fact of the record, in the order that a new draft has them
export const HEADED = [
  ['Work experience', 'employment'],
  ['Projects', 'project'],
  ['Education', 'education'],
] as const;
export const SKILLS = 'Skills';

export const entriesIn = ({ sections }: ResumeDocument) =>
  sections.flatMap((section) => section.entries);

// When an entry ends and starts, to put the newest first
const when = ({ dates }: Pick<ResumeEntry, 'dates'>) => [
  dates?.end === 'present' ? '9999' : (dates?.end ?? dates?.start ?? ''),
  dates?.start ?? '',
];
export const newestFirst = (a: Pick<ResumeEntry, 'dates'>, b: Pick<ResumeEntry, 'dates'>) => {
  const [aEnd, aStart] = when(a);
  const [bEnd, bStart] = when(b);
  return bEnd!.localeCompare(aEnd!) || bStart!.localeCompare(aStart!);
};

// The facts that may head an entry now: none that has not started yet
export const holding = (facts: ApprovedFact[], now: Date) =>
  facts.filter(({ payload }) => isValid(payload, monthNow(now)));

// The titles at one employer next to each other, the employer with the newest first
function byEmployer(sorted: ResumeEntry[]): ResumeEntry[] {
  const employers = new Map<string, ResumeEntry[]>();
  for (const entry of sorted) {
    const employer = entry.org?.toLowerCase() ?? entry.id;
    employers.set(employer, [...(employers.get(employer) ?? []), entry]);
  }
  return [...employers.values()].flat();
}

// The entries of a section that facts of one kind head: one for each fact, with that fact's id, so that its
// heading can be written again. An entry of `before` whose fact is not among them stays only while it has
// text. None is made for an id in `removed`.
export function headed(
  facts: ApprovedFact[],
  kind: (typeof HEADED)[number][1],
  before: ResumeEntry[] = [],
  removed: readonly string[] = [],
): ResumeEntry[] {
  const units = new Map(before.map((entry) => [entry.id, entry.units]));
  const current = facts
    .filter(({ factId, payload }) => payload.kind === kind && !removed.includes(factId))
    .map(({ factId, containerId, payload }) => ({
      id: factId,
      containerId,
      ...entryHeading(payload)!,
      units: units.get(factId) ?? [],
    }));
  const ids = new Set(current.map(({ id }) => id));
  const all = [...current, ...before.filter(({ id, units }) => !ids.has(id) && units.length > 0)];
  // text is never dropped, and the room that is left goes to the newest of the others
  const written = all.filter((entry) => entry.units.length > 0);
  const fitting = new Set(
    all
      .filter((entry) => entry.units.length === 0)
      .sort(newestFirst)
      .slice(0, MAX_SECTION_ENTRIES - written.length),
  );
  // cut before the grouping, which would put an old title ahead of a newer job elsewhere
  return byEmployer(
    all.filter((entry) => entry.units.length > 0 || fitting.has(entry)).sort(newestFirst),
  );
}

export function newDocument(header: ConfirmedContact, facts: ApprovedFact[]): ResumeDocument {
  const skills: ResumeSection = {
    id: randomUUID(),
    heading: SKILLS,
    entries: [
      { id: randomUUID(), containerId: null, title: null, org: null, dates: null, units: [] },
    ],
  };
  return {
    schemaVersion: 1,
    header,
    sections: [
      ...HEADED.map(([heading, kind]) => ({
        id: randomUUID(),
        heading,
        entries: headed(facts, kind),
      })),
      skills,
    ],
    pageTarget: 1,
  };
}
