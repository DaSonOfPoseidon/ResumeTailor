import { z } from 'zod';
import { ResumeDocument, Unit, UnitKind } from './documents.js';
import type { FactPayload } from './facts.js';
import type { CodeCheckResult, UnitTruth } from './truth.js';
import type { RunResponse } from './uploads.js';

// What a unit says, and the fact revisions that it rests on: from the user or from a model
export const UnitContent = Unit.pick({ text: true, supportingFactRevisionIds: true });
export type UnitContent = z.infer<typeof UnitContent>;

// The revision that the sender saw. A change to a unit's text compares the unit's revision, and a change
// to what the document holds, or in which order, compares the draft's.
const expected = { expectedRevision: Unit.shape.revision };

export const UpdateUnitRequest = UnitContent.extend(expected);
export type UpdateUnitRequest = z.infer<typeof UpdateUnitRequest>;

export const AddUnitRequest = UnitContent.extend({ ...expected, kind: UnitKind });
export type AddUnitRequest = z.infer<typeof AddUnitRequest>;

// For a change that only needs the draft's revision: removing a unit, leaving an entry out or taking it back,
// and writing the headings again
export const DraftRevisionRequest = z.object(expected);
export type DraftRevisionRequest = z.infer<typeof DraftRevisionRequest>;

// A unit is moved within its entry only: elsewhere it would stand under another job's heading
export const MoveUnitRequest = z.object({ ...expected, position: z.int().nonnegative() });
export type MoveUnitRequest = z.infer<typeof MoveUnitRequest>;

export const SectionOrderRequest = z.object({
  ...expected,
  sectionIds: ResumeDocument.shape.sections.element.shape.id.array(),
});
export type SectionOrderRequest = z.infer<typeof SectionOrderRequest>;

export const PageTargetRequest = z.object({
  ...expected,
  pageTarget: ResumeDocument.shape.pageTarget,
});
export type PageTargetRequest = z.infer<typeof PageTargetRequest>;

export const AcceptSuggestionRequest = z.object(expected);
export type AcceptSuggestionRequest = z.infer<typeof AcceptSuggestionRequest>;

export const ApproveUnitRequest = z.object(expected);
export type ApproveUnitRequest = z.infer<typeof ApproveUnitRequest>;

// A flag is cleared only by pointing at a fact, and at the result of it where there is one
export const ClearFlagRequest = z.object({
  ...expected,
  claim: z.int().nonnegative(),
  // the words of that claim, as the user saw them
  claimText: z.string(),
  factRevisionId: z.uuid(),
  metricId: z.uuid().nullable().default(null),
});
export type ClearFlagRequest = z.input<typeof ClearFlagRequest>;

// The facts that the page offers to clear a flag with, of those in use: the ones that the text cites, and the
// work of its job or project; an entry of neither takes any work. A quote-only line is used on its own, so no
// other fact passes beside one, and none passes beside another line.
export function backingFacts<
  Fact extends { revisionId: string; containerId: string | null; payload: FactPayload },
>(cited: string[], containerId: string | null, inUse: Fact[]): Fact[] {
  const own = cited.flatMap((id) => inUse.find((fact) => fact.revisionId === id) ?? []);
  const quoted = own.some(
    ({ payload }) => payload.kind === 'accomplishment' && payload.use === 'quote_only',
  );
  const work = inUse.filter(
    (fact) =>
      !quoted &&
      fact.payload.kind === 'accomplishment' &&
      fact.payload.use === 'free' &&
      (containerId === null || fact.containerId === containerId),
  );
  return [...new Set([...own, ...work])];
}

// The draft of an application, if it has one, with the newest run that wrote it and the newest that checked it,
// so that a page finds them again after it was left
export type DraftStatusResponse = {
  draftId: string | null;
  tailor: Pick<RunResponse, 'id' | 'status'> | null;
  verify: Pick<RunResponse, 'id' | 'status'> | null;
};

// The pages of a draft as they would be printed, one SVG each, of the document at `revision`, so that a page can
// drop an answer that is older than what it shows. An SVG goes into an <img> through a blob URL, never into the
// markup of a page.
export type DraftPreviewResponse = {
  revision: number;
  pages: string[];
  pageCount: number;
  // the first section that doesn't fit the page target, and every unit that doesn't
  overflow: { sectionId: string; unitIds: string[] } | null;
};

// A model's text for a unit that was edited while the model wrote it
export type SuggestionResponse = UnitContent & {
  id: string;
  unitId: string;
  madeForRevision: number;
  createdAt: string;
};

export type DraftResponse = {
  id: string;
  applicationId: string;
  revision: number;
  document: ResumeDocument;
  // the code checks of each unit, by its id
  checks: Record<string, CodeCheckResult[]>;
  // what the second model and the user found of each unit, and what still stops its approval, by its id
  truth: Record<string, UnitTruth>;
  // for each entry whose heading no longer matches its fact, what differs
  headingChecks: Record<string, CodeCheckResult[]>;
  suggestions: SuggestionResponse[];
};
