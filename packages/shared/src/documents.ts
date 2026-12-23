import { z } from 'zod';
import { ConfirmedContact, Period } from './facts.js';
import { line, list } from './text.js';

// A summary or a skills item can rest on many facts
export const MAX_UNIT_FACTS = 100;
export const MAX_UNIT_METRIC_REFS = 20;

// `quote` is the place in the unit's text that states the number
export const MetricRef = z.object({
  quote: line(200),
  factRevisionId: z.uuid(),
  metricId: z.uuid(),
});
export type MetricRef = z.infer<typeof MetricRef>;

export const UnitKind = z.enum(['bullet', 'summary', 'skill_item']);
export type UnitKind = z.infer<typeof UnitKind>;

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
  metricRefs: list(MetricRef, MAX_UNIT_METRIC_REFS),
});
export type Unit = z.infer<typeof Unit>;

// The title, organisation and dates are copied from the facts by code, never written by a model
export const ResumeEntry = z.object({
  id: z.uuid(),
  containerId: z.uuid().nullable(),
  // long enough for a degree with its field
  title: line(402).nullable(),
  org: line(200).nullable(),
  dates: Period.nullable(),
  units: list(Unit, 40),
});
export type ResumeEntry = z.infer<typeof ResumeEntry>;

export const ResumeSection = z.object({
  id: z.uuid(),
  heading: line(100),
  entries: list(ResumeEntry, 30),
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
  })
  .refine(uniqueIds, { message: 'two parts of the document have the same id' });
export type ResumeDocument = z.infer<typeof ResumeDocument>;
