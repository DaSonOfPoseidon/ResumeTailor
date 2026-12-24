import { createHash } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ContactInfo, DraftResponse, TruthProblem } from '@resumetailor/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db/client.js';
import { documentDraft, unitValidation } from '../db/schema/documents.js';
import { profile, skill } from '../db/schema/facts.js';
import { aiCall } from '../db/schema/llm.js';
import { workflowRun } from '../db/schema/workflow.js';
import { DraftService } from '../drafts/draft.service.js';
import { FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { type StepContext, WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { AwaitingUserError, MalformedOutputError } from '../llm/errors.js';
import { LlmService } from '../llm/llm.module.js';
import { createRedactor } from '../llm/redact.js';
import { type CheckedClaims, truthCheckTask } from '../llm/tasks/truth-check.js';
import { monthNow } from '../scoring/experience.js';
import { isValid } from '../scoring/settle.js';
import {
  asProblem,
  type AssessedUnit,
  citedBy,
  codeChecks,
  type PendingCheck,
  pendingChecks,
  readAssessment,
} from './assess.js';
import { CODE_CHECKS_VERSION } from './code-checks.js';

const WORKFLOW = 'verify';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;
// what the step saves of itself: what it has asked, whether or not the answer was of use
const Asked = z.object({ asked: z.array(z.string()) });
// what it keeps while it waits for the user: what the previews of external models have shown
const Shown = z.object({ shown: z.array(z.string()) });
type Draft = typeof documentDraft.$inferSelect;

export type Unresolved = { entryId: string; unitId: string | null; problems: TruthProblem[] };

const NOT_APPROVED: TruthProblem = {
  code: 'not_approved',
  quote: null,
  message: 'You have not approved this text.',
};

// A call as a preview shows it: the prompt that an external model would get
const asShown = ({ input }: PendingCheck, redaction: ContactInfo | null) =>
  createRedactor(redaction).redact(truthCheckTask.buildPrompt(input));
// that one model's preview had this text
const shownAs = (revisionId: string, text: string) =>
  `${revisionId}:${createHash('sha256').update(text).digest('hex')}`;

// One approval of an external model covers the whole step, so the preview shows everything that the step
// has left to send, not only its next call. What it showed is kept: the approval is for that, to that model,
// and no more.
function showingAll(
  error: AwaitingUserError,
  next: PendingCheck,
  rest: PendingCheck[],
  redaction: ContactInfo | null,
  shown: Set<string>,
): AwaitingUserError {
  const { reason } = error;
  if (reason.kind !== 'external_fallback_approval') {
    return error;
  }
  const others = rest.map((check) => asShown(check, redaction));
  const prompt = [reason.preview.prompt, ...others].join('\n\n');
  // runTask always names the revision
  const model = reason.toModelConfigRevisionId!;
  const now = [next, ...rest].map((check) => shownAs(model, asShown(check, redaction)));
  return new AwaitingUserError(
    { ...reason, preview: { ...reason.preview, prompt } },
    { shown: [...new Set([...shown, ...now])] },
  );
}

// The second model's check of a draft, and the user's approval of each unit. Nothing is approved while a
// code check fails, a claim is unresolved or the unit is unchecked, and every write here holds the lock that
// every edit of the draft takes.
@Injectable()
export class TruthService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly facts: FactService,
    private readonly drafts: DraftService,
    private readonly llm: LlmService,
    private readonly workflows: WorkflowService,
    private readonly registry: WorkflowRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(WORKFLOW, [
      {
        name: 'truth_check',
        handler: (ctx) => this.checkUnits(ctx),
        onDone: (tx, output, ctx) =>
          this.checkTheRest(tx, ctx.subjectId!, Asked.parse(output).asked),
      },
    ]);
  }

  // Starts a run that checks every unit that is not checked. While one is open for the draft, that one is
  // answered: it reads the draft again before each call, and hands what comes too late to another run.
  verify(draftId: string): Promise<{ runId: string }> {
    return this.drafts.change(draftId, async (tx) => {
      const [open] = await tx
        .select({ id: workflowRun.id })
        .from(workflowRun)
        .where(
          and(
            eq(workflowRun.kind, WORKFLOW),
            eq(workflowRun.subjectId, draftId),
            inArray(workflowRun.status, [...OPEN]),
          ),
        )
        .limit(1);
      return { runId: open?.id ?? (await this.workflows.startRun(WORKFLOW, draftId, tx)) };
    });
  }

  approve(draftId: string, unitId: string, revision: number): Promise<DraftResponse> {
    return this.answer(draftId, async (tx, draft) => {
      const { found } = await this.unit(tx, draft, unitId, revision);
      const [problem] = found.problems;
      if (problem) {
        throw new ConflictException(`This text can’t be approved yet. ${problem.message}`);
      }
      await this.mark(tx, draftId, found);
    });
  }

  // Every unit that nothing is said against, warnings included
  approveAll(draftId: string, draftRevision: number): Promise<DraftResponse> {
    return this.answer(draftId, async (tx, draft) => {
      if (draft.revision !== draftRevision) {
        throw new ConflictException('The draft was changed since you opened it');
      }
      const { entries } = await readAssessment(tx, this.facts, draft);
      for (const found of entries.flatMap(({ units }) => units)) {
        if (
          found.problems.length === 0 &&
          !found.checks.some(({ severity }) => severity === 'warning')
        ) {
          await this.mark(tx, draftId, found);
        }
      }
    });
  }

  // A flag that the user holds to be a mistake is cleared by pointing at the fact that backs the claim: an
  // accomplishment, or a fact that the text cites. The code checks run again with that fact beside the cited
  // ones, and have to pass. It counts only while the fact revision is in use. A claim is named by its number
  // and its words: the text may have been checked again since the user saw it, and another claim may have
  // that number now.
  clearFlag(
    draftId: string,
    unitId: string,
    revision: number,
    claim: number,
    claimText: string,
    factRevisionId: string,
    metricId: string | null = null,
  ): Promise<DraftResponse> {
    return this.answer(draftId, async (tx, draft) => {
      const { found, facts, skills, now } = await this.unit(tx, draft, unitId, revision);
      if (found.claims === null) {
        throw new ConflictException('This text is not checked yet');
      }
      const flagged = found.claims[claim];
      if (!flagged) {
        throw new NotFoundException(`This text has no claim ${claim}`);
      }
      if (flagged.text !== claimText) {
        throw new ConflictException('This text was checked again since you opened it');
      }
      if (!flagged.flagged) {
        throw new ConflictException('There is nothing to clear on this claim');
      }
      const inUse = new Map(
        facts
          .filter(({ payload }) => isValid(payload, monthNow(now)))
          .map((fact) => [fact.revisionId, fact.payload]),
      );
      const payload = inUse.get(factRevisionId);
      if (!payload) {
        throw new UnprocessableEntityException(
          'Only an approved fact that is in use can clear a flag',
        );
      }
      // Work that was done can back a claim as it is. Any other fact shows one thing, so it has to be one
      // that the text cites, which the checker has read beside the line.
      if (payload.kind !== 'accomplishment' && !citedBy(found.unit).includes(factRevisionId)) {
        throw new UnprocessableEntityException(
          'Only an accomplishment, or a fact that the text cites, can clear a flag. Cite this fact in the text and check the draft again.',
        );
      }
      const results = payload.kind === 'accomplishment' ? payload.metrics : [];
      if (metricId !== null && !results.some(({ id }) => id === metricId)) {
        throw new UnprocessableEntityException('That fact has no such result');
      }
      const evidence = [
        // one for each claim: an earlier one is here only if its fact is no longer in use
        ...(found.row!.clearingEvidence ?? []).filter((c) => c.claim !== claim),
        { claim, factRevisionId, metricId },
      ];
      const failed = codeChecks(
        found.unit,
        found.entry,
        facts,
        skills,
        evidence.map((c) => c.factRevisionId).filter((id) => inUse.has(id)),
        now,
      ).find(({ severity }) => severity === 'error');
      if (failed) {
        throw new UnprocessableEntityException(
          `With this fact the text still fails a check. ${failed.message} Change the text, or the facts that it cites.`,
        );
      }
      await tx
        .update(unitValidation)
        .set({ clearingEvidence: evidence, approvedAt: null })
        .where(this.rowFor(draftId, found));
    });
  }

  // What stops the draft from being finished: the headings that differ from the record, and every unit that
  // is not approved
  unresolved(draftId: string): Promise<Unresolved[]> {
    return this.db.transaction(
      async (tx) => {
        const [draft] = await tx.select().from(documentDraft).where(eq(documentDraft.id, draftId));
        if (!draft) {
          throw new NotFoundException(`No draft ${draftId}`);
        }
        const { entries } = await readAssessment(tx, this.facts, draft);
        return entries.flatMap(({ entry, heading, units }) => [
          ...(heading.length > 0
            ? [{ entryId: entry.id, unitId: null, problems: heading.map(asProblem) }]
            : []),
          ...units
            .filter(({ approvedAt }) => approvedAt === null)
            .map(({ unit, problems }) => ({
              entryId: entry.id,
              unitId: unit.id,
              problems: problems.length > 0 ? problems : [NOT_APPROVED],
            })),
        ]);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  // Runs `apply` with the draft locked, and answers with the draft as it then is
  private async answer(
    draftId: string,
    apply: (tx: Tx, draft: Draft) => Promise<void>,
  ): Promise<DraftResponse> {
    const applicationId = await this.drafts.change(draftId, async (tx, draft) => {
      await apply(tx, draft);
      return draft.applicationId;
    });
    return this.drafts.get(applicationId);
  }

  // A unit at the revision that the user saw, with what stands against it now
  private async unit(tx: Tx, draft: Draft, unitId: string, revision: number) {
    const assessment = await readAssessment(tx, this.facts, draft);
    const found = assessment.entries
      .flatMap(({ units }) => units)
      .find(({ unit }) => unit.id === unitId);
    if (!found) {
      throw new NotFoundException(`No unit ${unitId}`);
    }
    if (found.unit.revision !== revision) {
      throw new ConflictException('This text was changed since you opened it');
    }
    return { ...assessment, found };
  }

  private rowFor(draftId: string, { unit }: Pick<AssessedUnit, 'unit'>) {
    return and(
      eq(unitValidation.draftId, draftId),
      eq(unitValidation.unitId, unit.id),
      eq(unitValidation.unitRevision, unit.revision),
    );
  }

  // the row is there: a unit without a problem has been checked
  private async mark(tx: Tx, draftId: string, found: AssessedUnit): Promise<void> {
    await tx
      .update(unitValidation)
      .set({
        approvedAt: sql`coalesce(${unitValidation.approvedAt}, now())`,
        codeResults: found.checks,
        validatorVersions: { ...found.row!.validatorVersions, codeChecks: CODE_CHECKS_VERSION },
      })
      .where(this.rowFor(draftId, found));
  }

  private async pending(tx: Tx, { id, document }: Draft): Promise<PendingCheck[]> {
    const rows = await tx.select().from(unitValidation).where(eq(unitValidation.draftId, id));
    return pendingChecks(document, await this.facts.approvedFacts(tx), rows, new Date());
  }

  // One step for the whole draft, one call for each unit. Each result is saved as it comes, which takes minutes
  // on a CPU: a retry, a restart or a job that expired goes on with what is left.
  private async checkUnits(ctx: StepContext): Promise<z.infer<typeof Asked>> {
    const draftId = ctx.subjectId!;
    const asked = new Set<string>();
    const shown = new Set(ctx.kept ? Shown.parse(ctx.kept).shown : []);
    let unusable: MalformedOutputError | undefined;
    for (;;) {
      ctx.signal.throwIfAborted();
      // read again before each call: units are edited and added while this runs
      const unchecked = await this.db.transaction(
        async (tx) => {
          const [draft] = await tx
            .select()
            .from(documentDraft)
            .where(eq(documentDraft.id, draftId));
          return this.pending(tx, draft!);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
      const next = unchecked.find(({ key }) => !asked.has(key));
      if (!next) {
        break;
      }
      asked.add(next.key);
      // as confirmed now: this step runs long
      const [row] = await this.db.select({ contact: profile.contact }).from(profile);
      const redaction: ContactInfo | null = row?.contact ?? null;
      const text = asShown(next, redaction);
      try {
        const { output, aiCallIds } = await this.llm.run(truthCheckTask, next.input, {
          stepId: ctx.stepId,
          signal: ctx.signal,
          // a model is approved only for a text that its preview showed: one added or changed since is
          // asked about again
          approvedExternalRevisionIds: ctx.approvedExternalRevisionIds.filter((id) =>
            shown.has(shownAs(id, text)),
          ),
          redaction,
          bypassCache: next.again,
        });
        await this.save(draftId, next.key, output.claims, aiCallIds.at(-1)!);
      } catch (error) {
        if (error instanceof AwaitingUserError) {
          // what was asked without a usable answer is asked again after the approval, so it is shown too
          const rest = unchecked.filter(({ key }) => key !== next.key);
          throw showingAll(error, next, rest, redaction, shown);
        }
        // one unit that the model can't answer for doesn't keep the others unchecked
        if (!(error instanceof MalformedOutputError)) {
          throw error;
        }
        unusable = error;
      }
    }
    if (unusable) {
      throw unusable;
    }
    return { asked: [...asked] };
  }

  // Keeps the result of one call, unless the unit or what it was checked against changed meanwhile, or a
  // result is there already
  private async save(
    draftId: string,
    key: string,
    claims: CheckedClaims['claims'],
    aiCallId: string,
  ): Promise<void> {
    try {
      await this.drafts.change(draftId, async (tx, draft) => {
        const still = (await this.pending(tx, draft)).find((check) => check.key === key);
        if (!still) {
          return;
        }
        const { unit, entry, inputSha256 } = still;
        const byRef = new Map(citedBy(unit).map((id, at) => [`F${at + 1}`, id]));
        const [call] = await tx
          .select({ revisionId: aiCall.modelConfigRevisionId })
          .from(aiCall)
          .where(eq(aiCall.id, aiCallId));
        const checks = codeChecks(
          unit,
          entry,
          await this.facts.approvedFacts(tx),
          await tx.select().from(skill),
          [],
          new Date(),
        );
        const result = {
          codeResults: checks,
          verifierClaims: {
            inputSha256,
            claims: claims.map(({ text, status, facts, explanation }) => ({
              text,
              status,
              factRevisionIds: [...new Set(facts.flatMap((ref) => byRef.get(ref) ?? []))],
              unknownFact: facts.some((ref) => !byRef.has(ref)),
              explanation,
            })),
          },
          clearingEvidence: null,
          validatorVersions: {
            codeChecks: CODE_CHECKS_VERSION,
            prompt: truthCheckTask.promptVersion,
            modelConfigRevisionId: call!.revisionId,
          },
          approvedAt: null,
        };
        await tx
          .insert(unitValidation)
          .values({ draftId, unitId: unit.id, unitRevision: unit.revision, ...result })
          .onConflictDoUpdate({
            target: [unitValidation.draftId, unitValidation.unitId, unitValidation.unitRevision],
            set: result,
          });
      });
    } catch {
      // a database error quotes its statement and the values in it, which are the resume's text
      throw new Error('The result of a check could not be saved');
    }
  }

  // A unit that was added or edited after the step last looked would be left out, though a start in between was
  // answered with this run. So another run takes it, from the transaction that ends this one.
  private async checkTheRest(tx: Tx, draftId: string, asked: string[]): Promise<void> {
    const [draft] = await tx
      .select()
      .from(documentDraft)
      .where(eq(documentDraft.id, draftId))
      .for('update');
    const done = new Set(asked);
    if ((await this.pending(tx, draft!)).some(({ key }) => !done.has(key))) {
      await this.workflows.startRun(WORKFLOW, draftId, tx);
    }
  }
}
