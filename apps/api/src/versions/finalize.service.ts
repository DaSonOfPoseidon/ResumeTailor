import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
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
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import stringify from 'safe-stable-stringify';
import type { Db, Tx } from '../db/client.js';
import { documentDraft, draftSuggestion } from '../db/schema/documents.js';
import { profile } from '../db/schema/facts.js';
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

type Draft = typeof documentDraft.$inferSelect;
type Assessment = Awaited<ReturnType<typeof readAssessment>>;
type Pdf = { bytes: Buffer; pageCount: number };

// the outcomes of a call that gave an answer
const ANSWERED = ['succeeded', 'cached'] as const;

// thrown to take back the file of a version that another request made first
class AlreadyMade extends Error {
  constructor(readonly basisSha256: string) {
    super();
  }
}

const sha256 = (content: Buffer | string) => createHash('sha256').update(content).digest('hex');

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
function kept({ entries, facts, now }: Assessment) {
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
    private readonly renderer: RenderService,
  ) {}

  // While a new version would record the same, this gives the one there is, however often it is asked for
  async finalize(draftId: string, expectedRevision: number): Promise<FinalizeResponse> {
    const { draft, basisSha256 } = await this.ready(draftId, expectedRevision);
    if (entriesIn(draft.document).every(({ units }) => units.length === 0)) {
      throw new UnprocessableEntityException('This resume has no text yet.');
    }
    const made = await this.made(draft, basisSha256);
    if (made) {
      return made;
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
      return (await this.made(draft, error.basisSha256))!;
    }
  }

  // The draft at the revision that the user saw, with nothing open, and what it rests on, all as of one moment
  private ready(
    draftId: string,
    expectedRevision: number,
  ): Promise<{ draft: Draft; basisSha256: string }> {
    return this.db.transaction(
      async (tx) => {
        const [draft] = await tx.select().from(documentDraft).where(eq(documentDraft.id, draftId));
        if (!draft) {
          throw new NotFoundException(`No draft ${draftId}`);
        }
        expectRevision(draft, expectedRevision);
        const assessment = await readAssessment(tx, this.facts, draft);
        refuseOpen(openItems(assessment.entries));
        const { basisSha256 } = await this.record(tx, draft, assessment);
        return { draft, basisSha256 };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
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

  // Everything that a version records of the draft, but its number and its file, with a hash of it all: two
  // requests that would record the same get one version. Nothing may be open.
  private async record(tx: Tx, draft: Draft, assessment: Assessment) {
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
    const values = {
      applicationId: draft.applicationId,
      draftId: draft.id,
      draftRevision: draft.revision,
      document: draft.document,
      ...kept(assessment),
      jobPostingRevisionId: draft.jobPostingRevisionId,
      postingTextSha256: sha256(posting!.text),
      analysis: analysis && { schemaVersion: 1 as const, analysis },
      score: assessed ? { schemaVersion: 1 as const, score: assessed.score } : null,
      scoringVersionId: assessed?.scoringVersionId ?? null,
      templateVersionId: template!.id,
      rendererVersion: RENDERER_VERSION,
      models: await this.models(tx, draft.applicationId, assessment),
    };
    return { values, basisSha256: sha256(stringify(values)) };
  }

  // With the draft locked: nothing may be open now either, and the version and its file are written together
  private async save(tx: Tx, draft: Draft, { bytes, pageCount }: Pdf): Promise<FinalizeResponse> {
    const assessment = await readAssessment(tx, this.facts, draft);
    refuseOpen(openItems(assessment.entries));
    const { values, basisSha256 } = await this.record(tx, draft, assessment);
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
        sha256: sha256(bytes),
        size: bytes.length,
        pageCount,
        versionOwned: true,
      })
      .returning({ id: storedFile.id });
    const [version] = await tx
      .insert(documentVersion)
      .values({ ...values, basisSha256, number, fileId: file!.id })
      // the key decides which of two requests made the version, not a look before this
      .onConflictDoNothing({
        target: [
          documentVersion.draftId,
          documentVersion.draftRevision,
          documentVersion.basisSha256,
        ],
      })
      .returning({ id: documentVersion.id });
    if (!version) {
      throw new AlreadyMade(basisSha256);
    }
    return { versionId: version.id, number, warnings: await this.warnings(tx, draft) };
  }

  // The models that read the posting and wrote the drafts, by the calls of the runs that did, and those that
  // checked the units, by what their checks say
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
          eq(workflowRun.subjectId, applicationId),
          inArray(aiCall.outcome, [...ANSWERED]),
          inArray(workflowRun.kind, ['analyze', 'tailor']),
          // What a call gave is saved by the last step of its run, so the run has to have succeeded. Only the
          // analysis is saved as soon as the posting is read and as its requirements are sorted, and stays
          // though a later step fails.
          or(
            eq(workflowRun.status, 'succeeded'),
            and(
              inArray(jobStep.name, ['posting_analysis', 'requirement_sorting']),
              eq(jobStep.status, 'done'),
            ),
          ),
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

  // The version of this revision of the draft that records the same, if there is one
  private async made(draft: Draft, basisSha256: string): Promise<FinalizeResponse | undefined> {
    const [version] = await this.db
      .select({ versionId: documentVersion.id, number: documentVersion.number })
      .from(documentVersion)
      .where(
        and(
          eq(documentVersion.draftId, draft.id),
          eq(documentVersion.draftRevision, draft.revision),
          eq(documentVersion.basisSha256, basisSha256),
        ),
      );
    return version && { ...version, warnings: await this.warnings(this.db, draft) };
  }

  // What did not stop the version, and the user may still want to know
  private async warnings(db: Db | Tx, { id, document }: Draft): Promise<string[]> {
    const open = await db.$count(
      draftSuggestion,
      and(eq(draftSuggestion.draftId, id), eq(draftSuggestion.status, 'open')),
    );
    const [person] = await db.select({ contact: profile.contact }).from(profile);
    const warnings: string[] = [];
    if (open > 0) {
      warnings.push(
        open === 1
          ? '1 open suggestion is not part of this version.'
          : `${open} open suggestions are not part of this version.`,
      );
    }
    // the heading holds a copy, which only a refresh of the headings writes again
    if (!isDeepStrictEqual(document.header, person!.contact)) {
      warnings.push(
        'Your contact details changed after this heading was written. Refresh the headings to use them.',
      );
    }
    return warnings;
  }
}
