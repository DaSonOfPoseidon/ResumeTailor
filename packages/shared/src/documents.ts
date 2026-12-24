import { z } from 'zod';
import { ConfirmedContact, isWebLink, Period } from './facts.js';
import { line, list } from './text.js';

// A summary or a skills item can rest on many facts
export const MAX_UNIT_FACTS = 100;
export const MAX_ENTRY_UNITS = 40;
export const MAX_SECTION_ENTRIES = 30;

export const UnitKind = z.enum(['bullet', 'summary', 'skill_item']);
export type UnitKind = z.infer<typeof UnitKind>;

// How the text of a unit was written by tailoring: by the model, as the user's own line that a fact holds
// word for word, or as that line where the model's did not pass the checks or there is none
export const UnitOrigin = z.enum(['worded', 'quoted', 'fallback']);
export type UnitOrigin = z.infer<typeof UnitOrigin>;

// One piece of text of a resume, and the fact revisions that it rests on
export const Unit = z.object({
  id: z.uuid(),
  // counts the edits, and has to fit an integer column
  revision: z
    .int()
    .positive()
    .refine((value) => value <= 2_147_483_647, { message: 'is too large' }),
  kind: UnitKind,
  text: line(1000),
  supportingFactRevisionIds: list(z.uuid(), MAX_UNIT_FACTS),
  // only while the text is as tailoring wrote it: any edit takes it away
  origin: UnitOrigin.optional(),
});
export type Unit = z.infer<typeof Unit>;

// The title, organisation, dates and link are copied from the facts by code, never written by a model
export const ResumeEntry = z.object({
  id: z.uuid(),
  containerId: z.uuid().nullable(),
  // long enough for a degree with its field
  title: line(402).nullable(),
  org: line(200).nullable(),
  dates: Period.nullable(),
  // a project's web address; absent in documents made before entries had one
  url: line(500).refine(isWebLink, { message: 'must be a web address' }).nullable().optional(),
  units: list(Unit, MAX_ENTRY_UNITS),
});
export type ResumeEntry = z.infer<typeof ResumeEntry>;

export const ResumeSection = z.object({
  id: z.uuid(),
  heading: line(100),
  entries: list(ResumeEntry, MAX_SECTION_ENTRIES),
});
export type ResumeSection = z.infer<typeof ResumeSection>;

const uniqueIds = ({ sections }: { sections: ResumeSection[] }) => {
  const entries = sections.flatMap((section) => section.entries);
  const ids = [...sections, ...entries, ...entries.flatMap((entry) => entry.units)].map(
    ({ id }) => id,
  );
  return new Set(ids).size === ids.length;
};

export const ResumeDocument = z
  .object({
    schemaVersion: z.literal(1),
    header: ConfirmedContact,
    sections: list(ResumeSection, 12),
    pageTarget: z.union([z.literal(1), z.literal(2)]),
    // the jobs, projects and schools that the user left out, by the ids of their entries
    removedEntries: list(z.uuid(), 1000).optional(),
  })
  .refine(uniqueIds, { message: 'two parts of the document have the same id' });
export type ResumeDocument = z.infer<typeof ResumeDocument>;
