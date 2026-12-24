import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  MAX_ENTRY_UNITS,
  MAX_SECTION_ENTRIES,
  UnitContent,
  type ConfirmedContact,
  type DraftResponse,
  type ResumeDocument,
  type ResumeEntry,
  type ResumeSection,
  type Unit,
  type UnitKind,
} from '@resumetailor/shared';
import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { documentDraft, draftSuggestion, unitValidation } from '../db/schema/documents.js';
import { profile } from '../db/schema/facts.js';
import { application } from '../db/schema/postings.js';
import { type ApprovedFact, FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { monthNow } from '../scoring/experience.js';
import { isValid } from '../scoring/settle.js';
import { readAssessment, writerAmongCheckers } from '../truth/assess.js';
import { entryHeading } from '../truth/code-checks.js';

// as much as an integer column holds
const MAX_REVISION = 2_147_483_647;
// the sections that are headed by a fact of the record, in the order that a new draft has them
const HEADED = [
  ['Work experience', 'employment'],
  ['Projects', 'project'],
  ['Education', 'education'],
] as const;

function next(revision: number): number {
  if (revision >= MAX_REVISION) {
    throw new ConflictException('This was edited too often to take another change');
  }
  return revision + 1;
}

// When an entry ends and starts, to put the newest first
const when = ({ dates }: ResumeEntry) => [
  dates?.end === 'present' ? '9999' : (dates?.end ?? dates?.start ?? ''),
  dates?.start ?? '',
];
const newestFirst = (a: ResumeEntry, b: ResumeEntry) => {
  const [aEnd, aStart] = when(a);
  const [bEnd, bStart] = when(b);
  return bEnd!.localeCompare(aEnd!) || bStart!.localeCompare(aStart!);
};

// The facts that may head an entry now: none that has not started yet
const holding = (facts: ApprovedFact[], now: Date) =>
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
// text.
function headed(
  facts: ApprovedFact[],
  kind: (typeof HEADED)[number][1],
  before: ResumeEntry[] = [],
): ResumeEntry[] {
  const units = new Map(before.map((entry) => [entry.id, entry.units]));
  const current = facts
    .filter(({ payload }) => payload.kind === kind)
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

function newDocument(header: ConfirmedContact, facts: ApprovedFact[]): ResumeDocument {
  const skills: ResumeSection = {
    id: randomUUID(),
    heading: 'Skills',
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

const entriesIn = ({ sections }: ResumeDocument) => sections.flatMap((section) => section.entries);

function findUnit(document: ResumeDocument, unitId: string) {
  for (const entry of entriesIn(document)) {
    const at = entry.units.findIndex((unit) => unit.id === unitId);
    if (at !== -1) {
      return { entry, at, unit: entry.units[at]! };
    }
  }
  return undefined;
}

function expectUnit(document: ResumeDocument, unitId: string) {
  const found = findUnit(document, unitId);
  if (!found) {
    throw new NotFoundException(`No unit ${unitId}`);
  }
  return found;
}

type Draft = typeof documentDraft.$inferSelect;

function expectDraft(draft: Draft, revision: number): void {
  if (draft.revision !== revision) {
    throw new ConflictException('The draft was changed since you opened it');
  }
}

// The resume that is being worked on for an application. Every write locks the draft. A change of the
// document compares the revision that its sender saw: a unit's for its text, the draft's for what it holds
// and in which order. A suggestion is decided once.
// Text is stored whatever the checks say of it: they are worked out again on every read.
@Injectable()
export class DraftService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly facts: FactService,
  ) {}

  get(applicationId: string): Promise<DraftResponse> {
    return this.view(eq(documentDraft.applicationId, applicationId));
  }

  // A draft with the headings of the record and no text
  async create(applicationId: string): Promise<DraftResponse> {
    await this.db.transaction(async (tx) => {
      const [posting] = await tx
        .select({ revisionId: application.jobPostingRevisionId })
        .from(application)
        .where(eq(application.id, applicationId));
      if (!posting) {
        throw new NotFoundException(`No application ${applicationId}`);
      }
      const facts = holding(await this.facts.approvedFacts(tx), new Date());
      const document = newDocument(await this.contact(tx), facts);
      const added = await tx
        .insert(documentDraft)
        .values({ applicationId, jobPostingRevisionId: posting.revisionId, document })
        .onConflictDoNothing({ target: documentDraft.applicationId })
        .returning({ id: documentDraft.id });
      if (added.length === 0) {
        throw new ConflictException('This application already has a draft');
      }
    });
    return this.get(applicationId);
  }

  async updateUnit(
    draftId: string,
    unitId: string,
    expectedRevision: number,
    input: UnitContent,
  ): Promise<DraftResponse> {
    const content = UnitContent.parse(input);
    await this.change(draftId, async (tx, { document }) => {
      const { unit } = expectUnit(document, unitId);
      if (unit.revision !== expectedRevision) {
        throw new ConflictException('This text was changed since you opened it');
      }
      await this.edit(tx, draftId, unit, content);
    });
    return this.byId(draftId);
  }

  // A model's text for the revision of a unit that it was asked about. It never overwrites a newer one.
  async applyAiUnit(
    draftId: string,
    unitId: string,
    madeForRevision: number,
    result: UnitContent,
  ): Promise<'applied' | 'suggested' | 'dropped'> {
    const content = UnitContent.parse(result);
    return this.change(draftId, async (tx, { document }) => {
      const found = findUnit(document, unitId);
      if (!found) {
        return 'dropped';
      }
      if (found.unit.revision === madeForRevision) {
        await this.edit(tx, draftId, found.unit, content);
        return 'applied';
      }
      await tx.insert(draftSuggestion).values({
        draftId,
        unitId,
        unitRevision: madeForRevision,
        text: content.text,
        factRevisionIds: content.supportingFactRevisionIds,
      });
      return 'suggested';
    });
  }

  // `expectedRevision` is the unit's revision that the user saw beside the suggestion
  async acceptSuggestion(id: string, expectedRevision: number): Promise<DraftResponse> {
    const draftId = await this.decideSuggestion(id, 'accepted', async (tx, draft, suggestion) => {
      const found = findUnit(draft.document, suggestion.unitId);
      if (found?.unit.revision !== expectedRevision) {
        throw new ConflictException('This text was changed since you opened it');
      }
      await this.edit(tx, draft.id, found.unit, {
        text: suggestion.text,
        supportingFactRevisionIds: suggestion.factRevisionIds,
      });
    });
    return this.byId(draftId);
  }

  async discardSuggestion(id: string): Promise<DraftResponse> {
    return this.byId(await this.decideSuggestion(id, 'discarded'));
  }

  async addUnit(
    draftId: string,
    entryId: string,
    expectedRevision: number,
    { kind, ...input }: UnitContent & { kind: UnitKind },
  ): Promise<DraftResponse> {
    const content = UnitContent.parse(input);
    await this.change(draftId, (_, draft) => {
      expectDraft(draft, expectedRevision);
      const entry = entriesIn(draft.document).find(({ id }) => id === entryId);
      if (!entry) {
        throw new NotFoundException(`No entry ${entryId}`);
      }
      if (entry.units.length >= MAX_ENTRY_UNITS) {
        throw new UnprocessableEntityException(`An entry holds at most ${MAX_ENTRY_UNITS} texts`);
      }
      entry.units.push({ id: randomUUID(), revision: 1, kind, ...content });
    });
    return this.byId(draftId);
  }

  async removeUnit(
    draftId: string,
    unitId: string,
    expectedRevision: number,
  ): Promise<DraftResponse> {
    await this.change(draftId, async (tx, draft) => {
      expectDraft(draft, expectedRevision);
      const { entry, at } = expectUnit(draft.document, unitId);
      entry.units.splice(at, 1);
      await this.wipe(tx, draftId, unitId);
      await tx
        .update(draftSuggestion)
        .set({ status: 'discarded' })
        .where(
          and(
            eq(draftSuggestion.draftId, draftId),
            eq(draftSuggestion.unitId, unitId),
            eq(draftSuggestion.status, 'open'),
          ),
        );
    });
    return this.byId(draftId);
  }

  // Within its entry: elsewhere it would stand under another heading
  async moveUnit(
    draftId: string,
    unitId: string,
    expectedRevision: number,
    position: number,
  ): Promise<DraftResponse> {
    await this.change(draftId, (_, draft) => {
      expectDraft(draft, expectedRevision);
      const { entry, at, unit } = expectUnit(draft.document, unitId);
      if (position >= entry.units.length) {
        throw new BadRequestException(`This entry has no place ${position}`);
      }
      entry.units.splice(at, 1);
      entry.units.splice(position, 0, unit);
    });
    return this.byId(draftId);
  }

  async setSectionOrder(
    draftId: string,
    expectedRevision: number,
    sectionIds: string[],
  ): Promise<DraftResponse> {
    await this.change(draftId, (_, draft) => {
      expectDraft(draft, expectedRevision);
      const sections = new Map(draft.document.sections.map((section) => [section.id, section]));
      const ordered = [...new Set(sectionIds)].flatMap((id) => sections.get(id) ?? []);
      if (ordered.length !== sections.size || sectionIds.length !== sections.size) {
        throw new BadRequestException('Give every section of the draft once');
      }
      draft.document.sections = ordered;
    });
    return this.byId(draftId);
  }

  async setPageTarget(
    draftId: string,
    expectedRevision: number,
    pageTarget: ResumeDocument['pageTarget'],
  ): Promise<DraftResponse> {
    await this.change(draftId, (_, draft) => {
      expectDraft(draft, expectedRevision);
      draft.document.pageTarget = pageTarget;
    });
    return this.byId(draftId);
  }

  // Writes the header and the headed sections again from the record as it is now, which also adds what was
  // approved since. An entry with text whose fact is no longer in use stays, and every read reports it.
  async refreshHeadings(draftId: string, expectedRevision: number): Promise<DraftResponse> {
    await this.change(draftId, async (tx, draft) => {
      expectDraft(draft, expectedRevision);
      draft.document.header = await this.contact(tx);
      const facts = holding(await this.facts.approvedFacts(tx), new Date());
      for (const [heading, kind] of HEADED) {
        // no route changes the heading of a section
        const section = draft.document.sections.find((one) => one.heading === heading)!;
        section.entries = headed(facts, kind, section.entries);
      }
    });
    return this.byId(draftId);
  }

  private async contact(tx: Tx): Promise<ConfirmedContact> {
    const [row] = await tx.select({ contact: profile.contact }).from(profile);
    if (!row) {
      throw new ConflictException(
        'There are no confirmed contact details yet. Import a resume and confirm them first.',
      );
    }
    return row.contact;
  }

  // Runs `apply` with the draft locked, so changes of one draft come one after another. What it changed in
  // the document is saved, and counted by the draft's revision. Approvals are written under this lock too.
  change<T>(draftId: string, apply: (tx: Tx, draft: Draft) => T | Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      const [draft] = await tx
        .select()
        .from(documentDraft)
        .where(eq(documentDraft.id, draftId))
        .for('update');
      if (!draft) {
        throw new NotFoundException(`No draft ${draftId}`);
      }
      const before = structuredClone(draft.document);
      const result = await apply(tx, draft);
      if (!isDeepStrictEqual(draft.document, before)) {
        await tx
          .update(documentDraft)
          .set({ document: draft.document, revision: next(draft.revision), updatedAt: sql`now()` })
          .where(eq(documentDraft.id, draftId));
      }
      return result;
    });
  }

  // Gives a unit another text or other evidence, which wipes what was checked and approved of it
  private async edit(tx: Tx, draftId: string, unit: Unit, content: UnitContent): Promise<void> {
    const { text, supportingFactRevisionIds } = unit;
    if (isDeepStrictEqual({ text, supportingFactRevisionIds }, content)) {
      return;
    }
    Object.assign(unit, content, { revision: next(unit.revision) });
    await this.wipe(tx, draftId, unit.id);
  }

  private async wipe(tx: Tx, draftId: string, unitId: string): Promise<void> {
    await tx
      .delete(unitValidation)
      .where(and(eq(unitValidation.draftId, draftId), eq(unitValidation.unitId, unitId)));
  }

  // Marks an open suggestion, once, after `apply` did what goes with it. Returns the draft's id.
  private async decideSuggestion(
    id: string,
    status: 'accepted' | 'discarded',
    apply?: (
      tx: Tx,
      draft: Draft,
      suggestion: typeof draftSuggestion.$inferSelect,
    ) => Promise<void>,
  ): Promise<string> {
    const [known] = await this.db
      .select({ draftId: draftSuggestion.draftId })
      .from(draftSuggestion)
      .where(eq(draftSuggestion.id, id));
    if (!known) {
      throw new NotFoundException(`No suggestion ${id}`);
    }
    await this.change(known.draftId, async (tx, draft) => {
      // read again under the draft's lock, which every change of a suggestion holds
      const [suggestion] = await tx
        .select()
        .from(draftSuggestion)
        .where(eq(draftSuggestion.id, id));
      if (suggestion!.status !== 'open') {
        throw new ConflictException('This suggestion was already decided');
      }
      await apply?.(tx, draft, suggestion!);
      await tx.update(draftSuggestion).set({ status }).where(eq(draftSuggestion.id, id));
    });
    return known.draftId;
  }

  private byId(draftId: string): Promise<DraftResponse> {
    return this.view(eq(documentDraft.id, draftId));
  }

  private view(which: SQL): Promise<DraftResponse> {
    // one snapshot, so the checks are of the facts and the text that are answered with
    return this.db.transaction(
      async (tx) => {
        const [draft] = await tx.select().from(documentDraft).where(which);
        if (!draft) {
          throw new NotFoundException('There is no such draft');
        }
        const suggestions = await tx
          .select()
          .from(draftSuggestion)
          .where(and(eq(draftSuggestion.draftId, draft.id), eq(draftSuggestion.status, 'open')))
          .orderBy(asc(draftSuggestion.createdAt), asc(draftSuggestion.id));
        const { entries, rows } = await readAssessment(tx, this.facts, draft);
        const sameAsWriter = await writerAmongCheckers(tx, rows);
        const units = entries.flatMap((entry) => entry.units);
        return {
          id: draft.id,
          applicationId: draft.applicationId,
          revision: draft.revision,
          document: draft.document,
          checks: Object.fromEntries(units.map(({ unit, checks }) => [unit.id, checks])),
          truth: Object.fromEntries(
            units.map(({ unit, row, claims, problems, approvedAt }) => [
              unit.id,
              {
                claims,
                problems,
                approvedAt: approvedAt?.toISOString() ?? null,
                sameModelAsWriter:
                  claims !== null && sameAsWriter.has(row!.validatorVersions.modelConfigRevisionId),
              },
            ]),
          ),
          headingChecks: Object.fromEntries(
            entries.flatMap(({ entry, heading }) =>
              heading.length > 0 ? [[entry.id, heading]] : [],
            ),
          ),
          suggestions: suggestions.map((row) => ({
            id: row.id,
            unitId: row.unitId,
            madeForRevision: row.unitRevision,
            text: row.text,
            supportingFactRevisionIds: row.factRevisionIds,
            createdAt: row.createdAt.toISOString(),
          })),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
