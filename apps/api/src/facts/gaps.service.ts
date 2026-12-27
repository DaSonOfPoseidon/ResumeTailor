import { ConflictException, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  type FactKind,
  type FactPayload,
  type FactResponse,
  type FactsResponse,
  type Gap,
  type GapItem,
  gapsOf,
  type GapsResponse,
  type RunStartedResponse,
} from '@resumetailor/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { factGapDismissal, factSuggestion, skill } from '../db/schema/facts.js';
import { workflowRun } from '../db/schema/workflow.js';
import { DB } from '../jobs/jobs.module.js';
import { type StepContext, WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { MalformedOutputError, PermanentTaskError } from '../llm/errors.js';
import { LlmService } from '../llm/llm.module.js';
import { findDetailsTask, type FoundDetails } from '../llm/tasks/find-details.js';
import { FactService } from './facts.service.js';
import { detailsOf } from './find-details.js';

// the workflow that has a local model read results and skills out of achievement lines
const WORKFLOW = 'find_details';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;
// the kinds whose fact heads its job, project or school
const HEADS = new Set<FactKind>(['employment', 'project', 'education']);
// An attempt asks about no further line after this long, so that it doesn't hold up the other work of the app
const READING_BUDGET_MS = 60 * 60_000;

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;
// an item with the id of the revision that is shown of it
type Item = { revisionId: string; item: GapItem };

// The record in the order it is shown: container by container, the heading fact first, then the facts of none
function inOrder({ containers, facts }: FactsResponse): FactResponse[] {
  const places = new Map(containers.map(({ id }, at) => [id, at]));
  const place = ({ containerId }: FactResponse) =>
    containerId === null ? containers.length : places.get(containerId)!;
  const rank = ({ kind }: FactResponse) => (HEADS.has(kind) ? 0 : 1);
  return [...facts].sort((a, b) => place(a) - place(b) || rank(a) - rank(b));
}

const skillsIn = (payload: FactPayload) =>
  payload.kind === 'accomplishment'
    ? payload.skills
    : payload.kind === 'skill_claim'
      ? [payload.skill]
      : [];

// What the record lacks, and the reading of the lines that suggests some of it
@Injectable()
export class GapsService implements OnModuleInit {
  // the time, which a test sets
  clock = () => Date.now();
  // Lines that were asked about and got no answer. A later attempt reads them last, so that they can't keep the
  // others from being read.
  private readonly unanswered = new Set<string>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly facts: FactService,
    private readonly llm: LlmService,
    private readonly workflows: WorkflowService,
    private readonly registry: WorkflowRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(WORKFLOW, [
      { name: 'find_details', handler: (ctx) => this.readLines(ctx) },
    ]);
  }

  list(): Promise<GapsResponse> {
    return this.snapshot(async (tx) => {
      const [run] = await tx
        .select({ id: workflowRun.id, status: workflowRun.status })
        .from(workflowRun)
        .where(eq(workflowRun.kind, WORKFLOW))
        .orderBy(desc(workflowRun.createdAt))
        .limit(1);
      const items = (await this.incomplete(tx)).map(({ item }) => item);
      return { run: run ?? null, items };
    });
  }

  // Starts a reading of every line that lacks results or skills and wasn't read yet
  find(): Promise<RunStartedResponse> {
    return this.db.transaction(async (tx) => {
      // two clicks come one after another
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${WORKFLOW}, 0))`);
      const [open] = await tx
        .select({ id: workflowRun.id })
        .from(workflowRun)
        .where(and(eq(workflowRun.kind, WORKFLOW), inArray(workflowRun.status, [...OPEN])))
        .limit(1);
      if (open) {
        throw new ConflictException('Your lines are already being read');
      }
      return { runId: await this.workflows.startRun(WORKFLOW, null, tx) };
    });
  }

  private snapshot<T>(read: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(read, {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  // Each active fact with gaps that aren't dismissed. It is shown as its pending revision, or else the one in
  // use; a suggestion belongs to that revision alone.
  private async incomplete(tx: Tx): Promise<Item[]> {
    const record = await this.facts.record(tx);
    const dismissals = await tx.select().from(factGapDismissal);
    const dismissed = new Set(dismissals.map(({ factId, gap }) => `${factId} ${gap}`));
    const items = inOrder(record).flatMap((fact) => {
      const shown = fact.newest.status === 'pending' ? fact.newest : fact.current;
      if (fact.status !== 'active' || !shown) {
        return [];
      }
      const gaps: Gap[] = gapsOf(shown.payload).filter(
        (gap) => !dismissed.has(`${fact.id} ${gap}`),
      );
      return gaps.length === 0 ? [] : [{ fact, shown, gaps }];
    });
    const read = await tx
      .select()
      .from(factSuggestion)
      .where(
        inArray(
          factSuggestion.revisionId,
          items.map(({ shown }) => shown.id),
        ),
      );
    const suggestions = new Map(read.map((row) => [row.revisionId, row.details]));
    return items.map(({ fact, shown, gaps }) => ({
      revisionId: shown.id,
      item: {
        factId: fact.id,
        basedOnRevisionId: fact.newest.id,
        containerId: fact.containerId,
        payload: shown.payload,
        gaps,
        suggestion: suggestions.get(shown.id) ?? null,
      },
    }));
  }

  // One step, one call for each line, each saved as it comes: a retry, a restart or the next reading goes on
  // with what is left
  private async readLines(ctx: StepContext): Promise<void> {
    const began = this.clock();
    const asked = new Set<string>();
    // whether the model answered for any line of this attempt
    let answered = false;
    for (;;) {
      ctx.signal.throwIfAborted();
      // read again before each call: facts are changed and retired while this runs
      const items = await this.snapshot((tx) => this.incomplete(tx));
      const open = items.filter(
        ({ revisionId, item: { payload, gaps, suggestion } }) =>
          payload.kind === 'accomplishment' &&
          suggestion === null &&
          !asked.has(revisionId) &&
          gaps.some((gap) => gap === 'results' || gap === 'skills'),
      );
      const next = open.find(({ revisionId }) => !this.unanswered.has(revisionId)) ?? open[0];
      if (!next) {
        break;
      }
      // what is unread stays without a suggestion, and the next reading goes on there
      if (this.clock() - began >= READING_BUDGET_MS) {
        break;
      }
      asked.add(next.revisionId);
      const payload = next.item.payload as Accomplishment;
      let reply: FoundDetails | null = null;
      try {
        reply = await this.ask(payload.text, ctx);
      } finally {
        // a call that was cancelled says nothing about its line
        if (!reply && !ctx.signal.aborted) {
          this.unanswered.add(next.revisionId);
        }
      }
      // nothing is stored for it, so the next reading asks again
      if (!reply) {
        continue;
      }
      answered = true;
      const dictionary = await this.db.select().from(skill);
      const record = (await this.facts.approvedFacts()).flatMap((fact) => skillsIn(fact.payload));
      await this.db
        .insert(factSuggestion)
        .values({
          revisionId: next.revisionId,
          details: detailsOf(reply, payload, { dictionary, record }),
        })
        .onConflictDoNothing();
    }
    // A reading that got nothing says so, as a model that is set up wrongly answers for nothing. Another attempt
    // of the job wouldn't change that.
    if (asked.size > 0 && !answered) {
      throw new PermanentTaskError(
        'The model gave no usable answer for any line that it was asked about. If this happens again, check the model’s settings.',
      );
    }
  }

  // null when the model can't answer for this line, which doesn't stop the others
  private async ask(text: string, ctx: StepContext): Promise<FoundDetails | null> {
    try {
      const { output } = await this.llm.run(
        findDetailsTask,
        { text },
        { stepId: ctx.stepId, signal: ctx.signal },
      );
      return output;
    } catch (error) {
      if (!(error instanceof MalformedOutputError)) {
        throw error;
      }
      return null;
    }
  }
}
