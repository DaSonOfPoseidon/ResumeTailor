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
  UnitContent,
  type ConfirmedContact,
  type DraftResponse,
  type ResumeDocument,
  type ResumeEntry,
  type Unit,
  type UnitKind,
} from '@resumetailor/shared';
import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { withoutValues } from '../db/errors.js';
import { documentDraft, draftSuggestion, unitValidation } from '../db/schema/documents.js';
import { factRevision, profile } from '../db/schema/facts.js';
import { application } from '../db/schema/postings.js';
import { FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { readAssessment, writerAmongCheckers } from '../truth/assess.js';
import { entriesIn, HEADED, headed, holding, newDocument } from './entries.js';
import type { NewUnit } from './tailor.js';
import type { entryHeading } from '../truth/code-checks.js';

// as much as an integer column holds
const MAX_REVISION = 2_147_483_647;

function next(revision: number): number {
  if (revision >= MAX_REVISION) {
    throw new ConflictException('This was edited too often to take another change');
  }
  return revision + 1;
}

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
    await withoutValues(
      this.db.transaction(async (tx) => {
        if (!(await this.insert(tx, applicationId))) {
          throw new ConflictException('This application already has a draft');
        }
      }),
    );
    return this.get(applicationId);
  }

  // The draft of an application with the text that was written for it, by entry id. It is made if there is
  // none. In one that there is, the headings are written again, the text that is still as it was written is
  // replaced, and what the user wrote or changed stays, with the new text beside it as a suggestion. All of it
  // is part of `tx`, which holds the draft locked from then on. Returns the draft's id.
  async tailor(
    tx: Tx,
    applicationId: string,
    write: (document: ResumeDocument) => ReadonlyMap<string, readonly NewUnit[]>,
  ): Promise<string> {
    const made = await this.insert(tx, applicationId);
    const [draft] = await tx
      .select()
      .from(documentDraft)
      .where(eq(documentDraft.applicationId, applicationId))
      .for('update');
    const { id: draftId, document } = draft!;
    const before = structuredClone(document);
    for (const entry of entriesIn(document)) {
      for (const unit of entry.units.filter(({ origin }) => origin !== undefined)) {
        await this.forget(tx, draftId, unit.id);
      }
      entry.units = entry.units.filter(({ origin }) => origin === undefined);
    }
    // after the old lines are gone, so that no entry stays for them alone
    await this.writeHeadings(tx, document);
    const text = write(document);
    for (const entry of entriesIn(document)) {
      // the titles at one employer share its work, which a newer one takes from an older one
      const beside = entriesIn(document)
        .filter((other) => entry.containerId !== null && other.containerId === entry.containerId)
        .flatMap((other) => other.units)
        .filter(({ origin }) => origin === undefined);
      await this.merge(tx, draftId, entry, beside, text.get(entry.id) ?? []);
    }
    if (!isDeepStrictEqual(document, before)) {
      await tx
        .update(documentDraft)
        .set({ document, revision: made ? 1 : next(draft!.revision), updatedAt: sql`now()` })
        .where(eq(documentDraft.id, draftId));
    }
    return draftId;
  }

  // Puts what stands under the entries of retired doubles into the entry of the fact that is kept, in every
  // draft. What moved loses its check and approval, as after an edit. All of it is part of `tx`, which holds the
  // drafts locked from then on.
  async mergeEntries(
    tx: Tx,
    kept: { factId: string; containerId: string | null; heading: ReturnType<typeof entryHeading> },
    retired: readonly string[],
  ): Promise<void> {
    const rows = await tx.select().from(documentDraft).orderBy(asc(documentDraft.id)).for('update');
    for (const { id: draftId, document, revision } of rows) {
      const before = structuredClone(document);
      for (const section of document.sections) {
        const doubles = section.entries.filter(({ id }) => retired.includes(id));
        if (doubles.length === 0) {
          continue;
        }
        let into = section.entries.find(({ id }) => id === kept.factId);
        const moved: Unit[] = [];
        if (!into) {
          // the draft has none: a double's entry becomes it, also where the user had left the kept one out
          into = doubles[0]!;
          Object.assign(into, {
            id: kept.factId,
            containerId: kept.containerId,
            ...kept.heading,
          });
          moved.push(...into.units);
          if (document.removedEntries) {
            document.removedEntries = document.removedEntries.filter((id) => id !== kept.factId);
          }
        }
        for (const other of doubles.filter((one) => one !== into)) {
          moved.push(...other.units);
          into.units.push(...other.units);
        }
        if (into.units.length > MAX_ENTRY_UNITS) {
          throw new ConflictException(
            `A draft would have more than ${MAX_ENTRY_UNITS} texts under one of these. Remove some of them there first.`,
          );
        }
        section.entries = section.entries.filter(
          (entry) => entry === into || !doubles.includes(entry),
        );
        for (const unit of moved) {
          await this.wipe(tx, draftId, unit.id);
        }
      }
      // what the user left out under a double stays out under the kept one, unless the draft shows it
      const removed = document.removedEntries ?? [];
      if (
        removed.some((id) => retired.includes(id)) &&
        !removed.includes(kept.factId) &&
        !entriesIn(document).some(({ id }) => id === kept.factId)
      ) {
        document.removedEntries = [...removed, kept.factId];
      }
      if (!isDeepStrictEqual(document, before)) {
        await tx
          .update(documentDraft)
          .set({ document, revision: next(revision), updatedAt: sql`now()` })
          .where(eq(documentDraft.id, draftId));
      }
    }
  }

  // Adds new lines to an entry that holds only the user's own texts. A line of a fact that such a text
  // cites, or with the same words, is offered for that text instead of standing beside it. So is a line of a
  // fact that a text in `beside`, the user's texts of the same job or project, cites.
  private async merge(
    tx: Tx,
    draftId: string,
    entry: ResumeEntry,
    beside: readonly Unit[],
    lines: readonly NewUnit[],
  ): Promise<void> {
    const own = entry.units;
    // by fact, so that a text still counts after its fact was revised
    const cited = [...own, ...beside, ...lines].flatMap((unit) => unit.supportingFactRevisionIds);
    const revisions = await tx
      .select({ id: factRevision.id, factId: factRevision.factId })
      .from(factRevision)
      .where(inArray(factRevision.id, cited));
    const factOf = new Map(revisions.map(({ id, factId }) => [id, factId]));
    const factsOf = (unit: NewUnit | Unit) =>
      unit.supportingFactRevisionIds.map((id) => factOf.get(id) ?? id);

    const offered = new Set<Unit>();
    const ordered: Unit[] = [];
    // never at the cost of the user's text
    let room = MAX_ENTRY_UNITS - own.length;
    for (const line of lines) {
      const facts = factsOf(line);
      const cites = (unit: Unit) => factsOf(unit).some((id) => facts.includes(id));
      const held = own.find((unit) => unit.text === line.text || cites(unit)) ?? beside.find(cites);
      if (!held) {
        if (room > 0) {
          room -= 1;
          ordered.push({ id: randomUUID(), revision: 1, ...line });
        }
      } else {
        // one text may cite the facts of several lines: each of them is offered
        if (own.includes(held) && !offered.has(held)) {
          offered.add(held);
          ordered.push(held);
        }
        await this.offer(tx, draftId, held, line);
      }
    }
    entry.units = [...ordered, ...own.filter((unit) => !offered.has(unit))];
  }

  // A suggestion for a unit, unless the unit says it already or it is open
  private async offer(tx: Tx, draftId: string, unit: Unit, line: NewUnit): Promise<void> {
    const content = UnitContent.parse(line);
    const { text, supportingFactRevisionIds } = unit;
    if (isDeepStrictEqual({ text, supportingFactRevisionIds }, content)) {
      return;
    }
    const open = await tx
      .select({ text: draftSuggestion.text, factRevisionIds: draftSuggestion.factRevisionIds })
      .from(draftSuggestion)
      .where(
        and(
          eq(draftSuggestion.draftId, draftId),
          eq(draftSuggestion.unitId, unit.id),
          eq(draftSuggestion.status, 'open'),
        ),
      );
    const same = open.some((row) =>
      isDeepStrictEqual(
        { text: row.text, supportingFactRevisionIds: row.factRevisionIds },
        content,
      ),
    );
    if (!same) {
      await this.suggest(tx, draftId, unit.id, unit.revision, content);
    }
  }

  private async suggest(
    tx: Tx,
    draftId: string,
    unitId: string,
    unitRevision: number,
    { text, supportingFactRevisionIds }: UnitContent,
  ): Promise<void> {
    await tx
      .insert(draftSuggestion)
      .values({ draftId, unitId, unitRevision, text, factRevisionIds: supportingFactRevisionIds });
  }

  // Makes the draft of an application, unless it has one
  private async insert(tx: Tx, applicationId: string): Promise<boolean> {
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
    return added.length > 0;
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
      await this.suggest(tx, draftId, unitId, madeForRevision, content);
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
      await this.forget(tx, draftId, unitId);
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
      await this.writeHeadings(tx, draft.document);
    });
    return this.byId(draftId);
  }

  // Leaves a job, a project or a school out of this draft, with the text that stands under it
  async removeEntry(
    draftId: string,
    entryId: string,
    expectedRevision: number,
  ): Promise<DraftResponse> {
    await this.change(draftId, async (tx, draft) => {
      expectDraft(draft, expectedRevision);
      const section = draft.document.sections.find(
        ({ heading, entries }) =>
          HEADED.some(([headed]) => headed === heading) && entries.some(({ id }) => id === entryId),
      );
      if (!section) {
        throw new NotFoundException(`No job, project or school entry ${entryId}`);
      }
      for (const unit of section.entries.find(({ id }) => id === entryId)!.units) {
        await this.forget(tx, draftId, unit.id);
      }
      section.entries = section.entries.filter(({ id }) => id !== entryId);
      draft.document.removedEntries = [...(draft.document.removedEntries ?? []), entryId];
    });
    return this.byId(draftId);
  }

  // Takes back a removal. The entry is headed by the record again and has no text.
  async restoreEntry(
    draftId: string,
    entryId: string,
    expectedRevision: number,
  ): Promise<DraftResponse> {
    await this.change(draftId, async (tx, draft) => {
      expectDraft(draft, expectedRevision);
      const removed = draft.document.removedEntries ?? [];
      if (!removed.includes(entryId)) {
        throw new NotFoundException(`No entry ${entryId} was left out`);
      }
      draft.document.removedEntries = removed.filter((id) => id !== entryId);
      await this.writeHeadings(tx, draft.document);
    });
    return this.byId(draftId);
  }

  private async writeHeadings(tx: Tx, document: ResumeDocument): Promise<void> {
    document.header = await this.contact(tx);
    const facts = holding(await this.facts.approvedFacts(tx), new Date());
    for (const [heading, kind] of HEADED) {
      // no route changes the heading of a section
      const section = document.sections.find((one) => one.heading === heading)!;
      section.entries = headed(facts, kind, section.entries, document.removedEntries);
    }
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
    return withoutValues(
      this.db.transaction(async (tx) => {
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
            .set({
              document: draft.document,
              revision: next(draft.revision),
              updatedAt: sql`now()`,
            })
            .where(eq(documentDraft.id, draftId));
        }
        return result;
      }),
    );
  }

  // Gives a unit another text or other evidence, which wipes what was checked and approved of it
  private async edit(tx: Tx, draftId: string, unit: Unit, content: UnitContent): Promise<void> {
    const { text, supportingFactRevisionIds } = unit;
    if (isDeepStrictEqual({ text, supportingFactRevisionIds }, content)) {
      return;
    }
    Object.assign(unit, content, { revision: next(unit.revision) });
    delete unit.origin;
    await this.wipe(tx, draftId, unit.id);
  }

  // What goes with a unit that is taken out of its draft
  private async forget(tx: Tx, draftId: string, unitId: string): Promise<void> {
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
