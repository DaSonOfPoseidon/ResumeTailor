import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { DraftStatusResponse } from '@resumetailor/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { documentDraft } from '../db/schema/documents.js';
import { profile, skill } from '../db/schema/facts.js';
import { application } from '../db/schema/postings.js';
import { workflowRun } from '../db/schema/workflow.js';
import { FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { type StepContext, WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { LlmService } from '../llm/llm.module.js';
import { hasAnswer } from '../llm/run-task.js';
import { tailorEntryTask } from '../llm/tasks/tailor-entry.js';
import { startVerify, VERIFY_WORKFLOW } from '../truth/verify-run.js';
import { DraftService } from './draft.service.js';
import { type EntryReply, tailoredText, tailorEntries, tailorInput } from './tailor.js';

const WORKFLOW = 'tailor';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;
// the step of each job and project, as "entry:<id of the entry>"
const ENTRY = 'entry';

// Writes the draft of an application: one model call for each job and project, one step each, and then the
// draft in one go. A step each gives every call a time limit of its own, and an external model is asked
// about each prompt before it gets it.
@Injectable()
export class TailorService implements OnModuleInit {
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
      { name: ENTRY, repeated: true, handler: (ctx) => this.writeEntry(ctx) },
      {
        name: 'draft',
        handler: () => Promise.resolve(null),
        onDone: (tx, _, ctx) => this.save(tx, ctx),
      },
    ]);
  }

  async status(applicationId: string): Promise<DraftStatusResponse> {
    // the run before the draft: a run that is read as succeeded has committed its draft by then
    const tailor = await this.newestRun(WORKFLOW, applicationId);
    const [row] = await this.db
      .select({ draftId: documentDraft.id })
      .from(application)
      .leftJoin(documentDraft, eq(documentDraft.applicationId, application.id))
      .where(eq(application.id, applicationId));
    if (!row) {
      throw new NotFoundException(`No application ${applicationId}`);
    }
    return {
      draftId: row.draftId,
      tailor,
      verify: row.draftId ? await this.newestRun(VERIFY_WORKFLOW, row.draftId) : null,
    };
  }

  private async newestRun(kind: string, subjectId: string): Promise<DraftStatusResponse['tailor']> {
    const [run] = await this.db
      .select({ id: workflowRun.id, status: workflowRun.status })
      .from(workflowRun)
      .where(and(eq(workflowRun.kind, kind), eq(workflowRun.subjectId, subjectId)))
      .orderBy(desc(workflowRun.createdAt))
      .limit(1);
    return run ?? null;
  }

  async start(applicationId: string): Promise<string> {
    return this.db.transaction(async (tx) => {
      // two starts come one after the other
      const [row] = await tx
        .select({ analysis: application.analysis })
        .from(application)
        .where(eq(application.id, applicationId))
        .for('update');
      if (!row) {
        throw new NotFoundException(`No application ${applicationId}`);
      }
      if (row.analysis === null) {
        throw new ConflictException('This application is not analyzed yet');
      }
      const open = await tx
        .select({ id: workflowRun.id })
        .from(workflowRun)
        .where(
          and(
            eq(workflowRun.kind, WORKFLOW),
            eq(workflowRun.subjectId, applicationId),
            inArray(workflowRun.status, [...OPEN]),
          ),
        )
        .limit(1);
      if (open.length > 0) {
        throw new ConflictException('The resume for this application is already being written');
      }
      const facts = await this.facts.approvedFacts(tx);
      if (!facts.some(({ payload }) => payload.kind === 'accomplishment')) {
        throw new ConflictException('Approve some facts first');
      }
      // the draft needs them, and saying so now costs no model call
      const [contact] = await tx.select({ id: profile.id }).from(profile);
      if (!contact) {
        throw new ConflictException(
          'There are no confirmed contact details yet. Import a resume and confirm them first.',
        );
      }
      const entries = tailorEntries(facts, await this.removed(tx, applicationId), new Date());
      return this.workflows.startRun(
        WORKFLOW,
        applicationId,
        tx,
        entries.filter((entry) => entry.facts.length > 0).map(({ entryId }) => entryId),
      );
    });
  }

  // The entries that the user left out of the draft
  private async removed(db: Db | Tx, applicationId: string): Promise<string[]> {
    const [draft] = await db
      .select({ document: documentDraft.document })
      .from(documentDraft)
      .where(eq(documentDraft.applicationId, applicationId));
    return draft?.document.removedEntries ?? [];
  }

  // What the model says of one entry, with the facts as they are when it is asked. Null when nothing is left
  // to write for it.
  private async writeEntry(ctx: StepContext): Promise<EntryReply | null> {
    const applicationId = ctx.subjectId!;
    const [row] = await this.db
      .select({ analysis: application.analysis })
      .from(application)
      .where(eq(application.id, applicationId));
    const entry = tailorEntries(
      await this.facts.approvedFacts(),
      await this.removed(this.db, applicationId),
      new Date(),
    ).find(({ entryId }) => entryId === ctx.part);
    if (!entry || entry.facts.length === 0) {
      return null;
    }
    const { input, source } = tailorInput(row!.analysis!, entry);
    const [draft] = await this.db
      .select({ id: documentDraft.id })
      .from(documentDraft)
      .where(eq(documentDraft.applicationId, applicationId));
    const [person] = await this.db.select({ contact: profile.contact }).from(profile);
    const { output } = await this.llm.run(tailorEntryTask, input, {
      stepId: ctx.stepId,
      signal: ctx.signal,
      approvedExternalRevisionIds: ctx.approvedExternalRevisionIds,
      redaction: person?.contact ?? null,
      // whoever has a draft asks for a new one. A retry of this step takes what it paid for from the cache.
      bypassCache: draft !== undefined && !(await hasAnswer(this.db, ctx.stepId)),
    });
    return { source, lines: output.lines };
  }

  // Makes the lines of the replies and writes them into the draft, against the facts in use now
  private async save(tx: Tx, ctx: StepContext): Promise<void> {
    const applicationId = ctx.subjectId!;
    const [row] = await tx
      .select({ analysis: application.analysis })
      .from(application)
      .where(eq(application.id, applicationId));
    const checked = {
      analysis: row!.analysis!,
      facts: await this.facts.approvedFacts(tx),
      skills: await tx.select().from(skill),
      now: new Date(),
      replies: new Map(
        Object.entries(ctx.previous).flatMap(([name, output]): [string, EntryReply][] =>
          name.startsWith(`${ENTRY}:`) && output !== null
            ? [[name.slice(ENTRY.length + 1), output as EntryReply]]
            : [],
        ),
      ),
    };
    const draftId = await this.drafts.tailor(tx, applicationId, (document) =>
      tailoredText(document, checked),
    );
    // the new lines are checked as soon as they are there
    await startVerify(tx, this.workflows, draftId);
  }
}
