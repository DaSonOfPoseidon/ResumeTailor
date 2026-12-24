import { createHash } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type {
  EvidenceFact,
  FinalizeResponse,
  ResumeDocument,
  VersionModels,
} from '@resumetailor/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { documentDraft, draftSuggestion } from '../db/schema/documents.js';
import { storedFile } from '../db/schema/files.js';
import { aiCall } from '../db/schema/llm.js';
import { application, jobPostingRevision, strengthAssessment } from '../db/schema/postings.js';
import { templateVersion } from '../db/schema/templates.js';
import { documentVersion } from '../db/schema/versions.js';
import { jobStep, workflowRun } from '../db/schema/workflow.js';
import { DraftService } from '../drafts/draft.service.js';
import { entriesIn, holding } from '../drafts/entries.js';
import { type ApprovedFact, FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { renderFailure } from '../render/failure.js';
import { RenderService } from '../render/render.service.js';
import { TEMPLATE } from '../render/template-sync.js';
import { RENDERER_VERSION } from '../render/typst.js';
import { citedBy, openItems, readAssessment, type Unresolved } from '../truth/assess.js';
import { CODE_CHECKS_VERSION } from '../truth/code-checks.js';
import { TruthService } from '../truth/truth.service.js';

type Draft = typeof documentDraft.$inferSelect;
type Assessment = Awaited<ReturnType<typeof readAssessment>>;
type Pdf = { bytes: Buffer; pageCount: number };

// the workflow that writes drafts, and the outcomes of a call that gave it an answer
const WRITER_WORKFLOW = 'tailor';
const ANSWERED = ['succeeded', 'cached'] as const;

// thrown to take back the file of a version that another request made first
class AlreadyMade extends Error {}

function expectRevision(draft: Draft, revision: number): void {
  if (draft.revision !== revision) {
    throw new ConflictException('The draft was changed since you opened it');
  }
}

// Ids and codes only: the draft that is read says what each one means, and no error repeats a resume's text
function refuseOpen(open: Unresolved[]): void {
  if (open.length === 0) {
    return;
  }
  throw new UnprocessableEntityException({
    statusCode: 422,
    message: 'This resume is not ready to be finalized. Approve every text and fix what differs.',
    open: open.map(({ entryId, unitId, problems }) => ({
      entryId,
      unitId,
      codes: [...new Set(problems.map(({ code }) => code))],
    })),
  });
}

// the facts of these revisions, as they are recorded
const recorded = (revisionIds: string[], facts: ApprovedFact[]): EvidenceFact[] =>
  revisionIds.map((id) => facts.find(({ revisionId }) => revisionId === id)!);

// What a version keeps of the checks and facts that it rests on. Nothing may be open.
function basis({ entries, facts, now }: Assessment) {
  const heads = holding(facts, now);
  const units = entries.flatMap((entry) => entry.units);
  return {
    evidence: {
      schemaVersion: 1 as const,
      // an entry of the summary or the skills has no fact that heads it
      entries: entries.flatMap(({ entry }) => {
        const head = heads.filter(({ factId }) => factId === entry.id);
        return head.length === 0 ? [] : [{ entryId: entry.id, facts: head }];
      }),
      units: units.map(({ unit, claims }) => {
        const cleared = claims!.flatMap(({ clearedBy }) => clearedBy?.factRevisionId ?? []);
        return {
          unitId: unit.id,
          facts: recorded([...new Set([...citedBy(unit), ...cleared])], facts),
        };
      }),
    },
    validation: {
      schemaVersion: 1 as const,
      units: units.map(({ unit, row, checks, claims, approvedAt }) => ({
        unitId: unit.id,
        unitRevision: unit.revision,
        codeResults: checks,
        claims: claims!,
        validatorVersions: { ...row!.validatorVersions, codeChecks: CODE_CHECKS_VERSION },
        approvedAt: approvedAt!.toISOString(),
      })),
    },
  };
}

// Turns an approved draft into a version that never changes: the PDF, and everything that it rests on
@Injectable()
export class FinalizeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly facts: FactService,
    private readonly drafts: DraftService,
    private readonly truth: TruthService,
    private readonly renderer: RenderService,
  ) {}

  // The same revision of a draft gives the same version, however often it is asked for
  async finalize(draftId: string, expectedRevision: number): Promise<FinalizeResponse> {
    const [draft] = await this.db.select().from(documentDraft).where(eq(documentDraft.id, draftId));
    if (!draft) {
      throw new NotFoundException(`No draft ${draftId}`);
    }
    expectRevision(draft, expectedRevision);
    const made = await this.made(draftId, expectedRevision);
    if (made) {
      return made;
    }
    refuseOpen(await this.truth.unresolved(draftId));
    if (entriesIn(draft.document).every(({ units }) => units.length === 0)) {
      throw new UnprocessableEntityException('This resume has no text yet.');
    }
    // takes seconds, so no lock is held: what it rests on is checked again before anything is saved
    const pdf = await this.print(draft.document);
    try {
      return await this.drafts.change(draftId, (tx, locked) => {
        expectRevision(locked, expectedRevision);
        return this.save(tx, locked, pdf);
      });
    } catch (error) {
      if (!(error instanceof AlreadyMade)) {
        throw error;
      }
      return (await this.made(draftId, expectedRevision))!;
    }
  }

  // A PDF of the document that fits its page target and reads back as it was written
  private async print(document: ResumeDocument): Promise<Pdf> {
    const failed = (error: unknown): never => {
      throw renderFailure(error);
    };
    const { bytes, pageCount, overflow } = await this.renderer.renderPdf(document).catch(failed);
    if (pageCount > document.pageTarget) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: `The resume has ${pageCount} pages and has to fit on ${document.pageTarget}. Shorten it, or allow more pages.`,
        overflow,
      });
    }
    const extraction = await this.renderer.checkExtraction(bytes, document).catch(failed);
    if (!extraction.ok) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: 'The text of the PDF does not read back as it was written.',
        extraction,
      });
    }
    return { bytes, pageCount };
  }

  // With the draft locked: nothing may be open now either, and the version and its file are written together
  private async save(tx: Tx, draft: Draft, { bytes, pageCount }: Pdf): Promise<FinalizeResponse> {
    const assessment = await readAssessment(tx, this.facts, draft);
    refuseOpen(openItems(assessment.entries));
    const { evidence, validation } = basis(assessment);
    const [posting] = await tx
      .select({ text: jobPostingRevision.text })
      .from(jobPostingRevision)
      .where(eq(jobPostingRevision.id, draft.jobPostingRevisionId));
    const [{ analysis }] = await tx
      .select({ analysis: application.analysis })
      .from(application)
      .where(eq(application.id, draft.applicationId));
    const [assessed] = await tx
      .select({
        score: strengthAssessment.score,
        scoringVersionId: strengthAssessment.scoringVersionId,
      })
      .from(strengthAssessment)
      .where(eq(strengthAssessment.applicationId, draft.applicationId))
      .orderBy(desc(strengthAssessment.number))
      .limit(1);
    const [template] = await tx
      .select({ id: templateVersion.id })
      .from(templateVersion)
      .where(
        and(eq(templateVersion.name, TEMPLATE.name), eq(templateVersion.number, TEMPLATE.number)),
      );
    // the draft's lock is the application's: it has one draft
    const [{ number }] = await tx
      .select({ number: sql<number>`coalesce(max(${documentVersion.number}), 0) + 1` })
      .from(documentVersion)
      .where(eq(documentVersion.applicationId, draft.applicationId));
    const [file] = await tx
      .insert(storedFile)
      .values({
        kind: 'version_pdf',
        mime: 'application/pdf',
        bytes,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
        pageCount,
        versionOwned: true,
      })
      .returning({ id: storedFile.id });
    const [version] = await tx
      .insert(documentVersion)
      .values({
        applicationId: draft.applicationId,
        draftId: draft.id,
        number,
        draftRevision: draft.revision,
        document: draft.document,
        evidence,
        jobPostingRevisionId: draft.jobPostingRevisionId,
        postingTextSha256: createHash('sha256').update(posting!.text).digest('hex'),
        analysis: analysis && { schemaVersion: 1, analysis },
        score: assessed ? { schemaVersion: 1, score: assessed.score } : null,
        scoringVersionId: assessed?.scoringVersionId ?? null,
        templateVersionId: template!.id,
        rendererVersion: RENDERER_VERSION,
        validation,
        models: await this.models(tx, draft.applicationId, assessment),
        fileId: file!.id,
      })
      // the key decides which of two requests made the version, not a look before this
      .onConflictDoNothing({ target: [documentVersion.draftId, documentVersion.draftRevision] })
      .returning({ id: documentVersion.id });
    if (!version) {
      throw new AlreadyMade();
    }
    return { versionId: version.id, number, warnings: await this.warnings(tx, draft.id) };
  }

  // The models that wrote the application's drafts, by the calls of the runs that did, and those that checked
  // the units, by what their checks say
  private async models(
    tx: Tx,
    applicationId: string,
    { entries }: Assessment,
  ): Promise<VersionModels> {
    const wrote = await tx
      .selectDistinct({
        taskName: aiCall.taskName,
        modelConfigRevisionId: aiCall.modelConfigRevisionId,
      })
      .from(aiCall)
      .innerJoin(jobStep, eq(jobStep.id, aiCall.jobStepId))
      .innerJoin(workflowRun, eq(workflowRun.id, jobStep.workflowRunId))
      .where(
        and(
          eq(workflowRun.kind, WRITER_WORKFLOW),
          eq(workflowRun.subjectId, applicationId),
          eq(workflowRun.status, 'succeeded'),
          inArray(aiCall.outcome, [...ANSWERED]),
        ),
      )
      .orderBy(aiCall.taskName, aiCall.modelConfigRevisionId);
    const checked = new Set(
      entries
        .flatMap((entry) => entry.units)
        .map(({ row }) => row!.validatorVersions.modelConfigRevisionId),
    );
    return {
      schemaVersion: 1,
      calls: [
        ...wrote,
        ...[...checked].sort().map((modelConfigRevisionId) => ({
          taskName: 'truth_check',
          modelConfigRevisionId,
        })),
      ],
    };
  }

  // The version of this revision of the draft, if there is one
  private async made(
    draftId: string,
    draftRevision: number,
  ): Promise<FinalizeResponse | undefined> {
    const [version] = await this.db
      .select({ versionId: documentVersion.id, number: documentVersion.number })
      .from(documentVersion)
      .where(
        and(eq(documentVersion.draftId, draftId), eq(documentVersion.draftRevision, draftRevision)),
      );
    return version && { ...version, warnings: await this.warnings(this.db, draftId) };
  }

  private async warnings(db: Db | Tx, draftId: string): Promise<string[]> {
    const open = await db.$count(
      draftSuggestion,
      and(eq(draftSuggestion.draftId, draftId), eq(draftSuggestion.status, 'open')),
    );
    if (open === 0) {
      return [];
    }
    return [
      open === 1
        ? '1 open suggestion is not part of this version.'
        : `${open} open suggestions are not part of this version.`,
    ];
  }
}
