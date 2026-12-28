import { ConflictException, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  type ContainerKind,
  type DecideLinesRequest,
  type DoubleFact,
  type DoublesResponse,
  type FactKind,
  type FactPayload,
  type MergeDoublesRequest,
  type MergeDoublesResponse,
  type RunStartedResponse,
} from '@resumetailor/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { factRevision, lineComparison, lineDecision, skill } from '../db/schema/facts.js';
import { workflowRun } from '../db/schema/workflow.js';
import { DraftService } from '../drafts/draft.service.js';
import { FactService } from '../facts/facts.service.js';
import { readEach } from '../facts/reading.js';
import { filled, groupsOf, liveFacts, type RecordedFact } from '../facts/same.js';
import { DB } from '../jobs/jobs.module.js';
import { type StepContext, WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { MalformedOutputError } from '../llm/errors.js';
import { LlmService } from '../llm/llm.module.js';
import { findDoublesTask } from '../llm/tasks/find-doubles.js';
import { termIndex } from '../scoring/terms.js';
import { entryHeading } from '../truth/code-checks.js';
import { type Call, callsFor, type Line, pairKey } from './lines.js';

// the workflow that has a local model say which lines describe the same work
const WORKFLOW = 'find_doubles';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;
// the kinds whose fact heads its job, project or school
const HEADS = new Set<FactKind>(['employment', 'project', 'education']);
// the places whose lines are compared
const WITH_LINES = new Set<ContainerKind>(['job', 'project']);

type Canonical = (skill: string) => string;
type Group = { keep: RecordedFact; others: RecordedFact[] };

// the version of a fact that is shown: the one that waits, or else the one in use
const shownOf = ({ current, newest }: RecordedFact) =>
  newest.status === 'pending' ? newest : (current ?? newest);
const view = (fact: RecordedFact): DoubleFact => ({
  factId: fact.factId,
  basedOnRevisionId: fact.newest.id,
  shownRevisionId: shownOf(fact).id,
  containerId: fact.containerId,
  payload: shownOf(fact).payload,
  inUse: fact.inUse,
});

// What can be merged. The double of a heading is left out where its job, project or school has another heading
// that is not one of the doubles: that one would move too.
function mergesOf(facts: RecordedFact[], canonical: Canonical): Group[] {
  const candidates = facts.filter(({ rejected }) => !rejected);
  return groupsOf(candidates, canonical).flatMap(([keep, ...rest]) => {
    const doubled = new Set(rest.map(({ factId }) => factId));
    const others = rest.filter(
      (other) =>
        !HEADS.has(other.kind) ||
        other.containerId === keep!.containerId ||
        candidates.every(
          (fact) =>
            fact.containerId !== other.containerId ||
            fact.kind !== other.kind ||
            doubled.has(fact.factId),
        ),
    );
    return others.length === 0 ? [] : [{ keep: keep!, others }];
  });
}

// What the kept fact says with what the others add to it: its own payload, the very same, where they add nothing.
// The list shows it and a merge proposes it.
function mergedOf(keep: RecordedFact, others: RecordedFact[], canonical: Canonical): FactPayload {
  // of each double its newest version only: what an older one says may be what the user corrected
  return others
    .map((other) => shownOf(other).payload)
    .reduce(
      (payload, other) => filled(payload, other, canonical) ?? payload,
      shownOf(keep).payload,
    );
}

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

// The record as far as doubles go: what is held twice, and the lines with what was said of them
type Read = {
  // the active facts, the one to keep of two first
  facts: RecordedFact[];
  canonical: Canonical;
  // the lines that may be compared, the oldest first
  lines: Line[];
  // the pairs of lines that may say the same and are not yet decided, the one to keep first
  pairs: [Line, Line][];
  calls: Call[];
};

@Injectable()
export class DoublesService implements OnModuleInit {
  // the time, which a test sets
  clock = () => Date.now();
  // calls that got no answer
  private readonly unanswered = new Set<string>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly facts: FactService,
    private readonly drafts: DraftService,
    private readonly llm: LlmService,
    private readonly workflows: WorkflowService,
    private readonly registry: WorkflowRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(WORKFLOW, [{ name: WORKFLOW, handler: (ctx) => this.compare(ctx) }]);
  }

  list(): Promise<DoublesResponse> {
    return this.snapshot(async (tx) => {
      const [run] = await tx
        .select({ id: workflowRun.id, status: workflowRun.status })
        .from(workflowRun)
        .where(eq(workflowRun.kind, WORKFLOW))
        .orderBy(desc(workflowRun.createdAt))
        .limit(1);
      const { facts, canonical, pairs, calls } = await this.read(tx);
      return {
        run: run ?? null,
        merges: mergesOf(facts, canonical).map(({ keep, others }) => ({
          keep: view(keep),
          others: others.map(view),
          merged: mergedOf(keep, others, canonical),
        })),
        lines: pairs.map(([first, second]) => ({
          first: asDouble(first),
          second: asDouble(second),
        })),
        toCompare: new Set(calls.map(({ first }) => first[0]!.containerId)).size,
      };
    });
  }

  // Merges one group as it was shown: what the others add to the kept fact is proposed for it, their jobs, projects
  // or schools go into its own, they are retired, and open drafts follow
  merge({
    keepFactId,
    otherFactIds,
    basedOnRevisionIds,
    shownRevisionIds,
  }: MergeDoublesRequest): Promise<MergeDoublesResponse> {
    return this.db.transaction(async (tx) => {
      await this.facts.lockRecord(tx);
      const { facts, canonical } = await this.read(tx);
      const group = mergesOf(facts, canonical).find(({ keep }) => keep.factId === keepFactId);
      if (
        !group ||
        !sameIds(
          group.others.map(({ factId }) => factId),
          otherFactIds,
        ) ||
        !sameIds(
          [group.keep, ...group.others].map(({ newest }) => newest.id),
          basedOnRevisionIds,
        ) ||
        // what was shown is what gets merged
        !sameIds(
          [group.keep, ...group.others].map((fact) => shownOf(fact).id),
          shownRevisionIds,
        )
      ) {
        throw new ConflictException('Your record changed since you opened it. Look again.');
      }
      const { keep, others } = group;
      const proposedRevisionId = await this.propose(tx, keep, others, canonical);
      const heads = HEADS.has(keep.kind);
      for (const other of others) {
        if (heads && other.containerId !== keep.containerId) {
          await this.facts.mergeContainers(tx, other.containerId!, keep.containerId!);
        }
        await this.facts.retire(other.factId, tx);
      }
      if (heads) {
        await this.drafts.mergeEntries(
          tx,
          {
            factId: keep.factId,
            containerId: keep.containerId,
            heading: keep.current && entryHeading(keep.current.payload),
          },
          others.map(({ factId }) => factId),
        );
      }
      return { proposedRevisionId };
    });
  }

  // What the user says to a pair of lines
  decideLines({ first, second, keep }: DecideLinesRequest): Promise<void> {
    return this.db.transaction(async (tx) => {
      await this.facts.lockRecord(tx);
      const { pairs } = await this.read(tx);
      const listed = pairs.some(
        ([a, b]) =>
          a.factId === first.factId &&
          b.factId === second.factId &&
          a.basedOnRevisionId === first.basedOnRevisionId &&
          b.basedOnRevisionId === second.basedOnRevisionId &&
          a.shownRevisionId === first.shownRevisionId &&
          b.shownRevisionId === second.shownRevisionId,
      );
      if (!listed) {
        throw new ConflictException('These lines changed since you opened them. Look again.');
      }
      const droppedFactId = { both: null, first: second.factId, second: first.factId }[keep];
      const [firstFactId, secondFactId] = [first.factId, second.factId].sort();
      await tx
        .insert(lineDecision)
        .values({ firstFactId: firstFactId!, secondFactId: secondFactId!, droppedFactId })
        .onConflictDoNothing();
      if (droppedFactId !== null) {
        await this.facts.retire(droppedFactId, tx);
      }
    });
  }

  // Starts a comparison of the lines that are not compared yet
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
        throw new ConflictException('Your lines are already being compared');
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

  private async propose(
    tx: Tx,
    keep: RecordedFact,
    others: RecordedFact[],
    canonical: Canonical,
  ): Promise<string | null> {
    const merged = mergedOf(keep, others, canonical);
    if (merged === shownOf(keep).payload) {
      return null;
    }
    const { revisionId } = await this.facts.proposeRevision(
      keep.factId,
      merged,
      { kind: 'manual' },
      keep.newest.id,
      tx,
    );
    return revisionId;
  }

  private async read(tx: Tx): Promise<Read> {
    const record = await this.facts.record(tx);
    const facts = liveFacts(record);
    const canonical = termIndex(await tx.select().from(skill));

    const places = new Map(record.containers.map(({ id, kind }) => [id, kind]));
    const rank = new Map(facts.map(({ factId }, at) => [factId, at]));
    const byId = new Map(facts.map((fact) => [fact.factId, fact]));
    // the record is in the order that its facts were made
    const written = record.facts.flatMap(({ id }) => {
      const fact = byId.get(id);
      return fact &&
        !fact.rejected &&
        fact.kind === 'accomplishment' &&
        fact.containerId !== null &&
        WITH_LINES.has(places.get(fact.containerId)!)
        ? [fact]
        : [];
    });
    const firsts = await tx
      .select({ factId: factRevision.factId, source: factRevision.source })
      .from(factRevision)
      .where(
        and(
          eq(factRevision.number, 1),
          inArray(
            factRevision.factId,
            written.map(({ factId }) => factId),
          ),
        ),
      );
    const sources = new Map(
      firsts.map(({ factId, source }) => [
        factId,
        source.kind === 'imported' ? source.fileId : 'user',
      ]),
    );
    const lines = written.map((fact): Line => {
      const revision = shownOf(fact);
      return {
        ...view(fact),
        containerId: fact.containerId!,
        revisionId: revision.id,
        text: (revision.payload as Extract<FactPayload, { kind: 'accomplishment' }>).text,
        source: sources.get(fact.factId)!,
      };
    });

    const compared = await tx.select().from(lineComparison);
    const decided = new Set(
      (await tx.select().from(lineDecision)).map((row) =>
        pairKey(row.firstFactId, row.secondFactId),
      ),
    );
    const byRevision = new Map(lines.map((line) => [line.revisionId, line]));
    const pairs = compared
      .flatMap((row): [Line, Line][] => {
        const one = byRevision.get(row.firstRevisionId);
        const other = byRevision.get(row.secondRevisionId);
        if (
          !row.same ||
          !one ||
          !other ||
          one.containerId !== other.containerId ||
          decided.has(pairKey(one.factId, other.factId))
        ) {
          return [];
        }
        return [rank.get(one.factId)! < rank.get(other.factId)! ? [one, other] : [other, one]];
      })
      .sort(
        (a, b) =>
          rank.get(a[0].factId)! - rank.get(b[0].factId)! ||
          rank.get(a[1].factId)! - rank.get(b[1].factId)!,
      );

    const done = new Set(compared.map((row) => pairKey(row.firstRevisionId, row.secondRevisionId)));
    const calls = callsFor(
      lines,
      (a, b) =>
        done.has(pairKey(a.revisionId, b.revisionId)) || decided.has(pairKey(a.factId, b.factId)),
    );
    return { facts, canonical, lines, pairs, calls };
  }

  // One step, one call for each part of the lines of a job or project
  private compare(ctx: StepContext): Promise<void> {
    return readEach<Call>({
      signal: ctx.signal,
      clock: this.clock,
      unanswered: this.unanswered,
      open: async () => (await this.snapshot((tx) => this.read(tx))).calls,
      keyOf: ({ first, second }) =>
        [...first, ...second].map(({ revisionId }) => revisionId).join(),
      read: (call) => this.ask(call, ctx),
    });
  }

  // Asks about one call, and saves what the reply says of each line of the second list that it names with a line
  // of the first, or with "none". False when it says that of none, which doesn't stop the other calls.
  private async ask({ first, second }: Call, ctx: StepContext): Promise<boolean> {
    let items;
    try {
      const { output } = await this.llm.run(
        findDoublesTask,
        { first: first.map(({ text }) => text), second: second.map(({ text }) => text) },
        // what it says is saved here, so a reply of no use must not come back from the cache
        { stepId: ctx.stepId, signal: ctx.signal, bypassCache: true },
      );
      items = output.items;
    } catch (error) {
      if (!(error instanceof MalformedOutputError)) {
        throw error;
      }
      return false;
    }
    // the line that a label such as "B2" stands for
    const labelled = (label: string, letter: 'A' | 'B', lines: Line[]) => {
      const [, at] = new RegExp(`^${letter}([1-9]\\d*)$`, 'i').exec(label.trim()) ?? [];
      return lines[Number(at) - 1];
    };
    const answered = new Set<Line>();
    const rows = items.flatMap((item) => {
      const line = labelled(item.line, 'B', second);
      const partner = labelled(item.same, 'A', first);
      if (!line || answered.has(line) || (!partner && item.same.trim().toLowerCase() !== 'none')) {
        return [];
      }
      answered.add(line);
      return first.map((other) => {
        const [firstRevisionId, secondRevisionId] = [other.revisionId, line.revisionId].sort();
        return {
          firstRevisionId: firstRevisionId!,
          secondRevisionId: secondRevisionId!,
          same: other === partner,
        };
      });
    });
    if (rows.length > 0) {
      await this.db.insert(lineComparison).values(rows).onConflictDoNothing();
    }
    return rows.length > 0;
  }
}

// a line as the answer shows it
const asDouble = ({
  factId,
  basedOnRevisionId,
  shownRevisionId,
  containerId,
  payload,
  inUse,
}: Line): DoubleFact => ({
  factId,
  basedOnRevisionId,
  shownRevisionId,
  containerId,
  payload,
  inUse,
});
