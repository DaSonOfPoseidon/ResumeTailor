import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  type ContainerKind,
  type ContainerResponse,
  type CreateContainerRequest,
  type Decision,
  type FactKind,
  type FactPayload,
  type FactResponse,
  type FactRevisionResponse,
  type FactSource,
  type FactsResponse,
  type Gap,
  missingPartsText,
} from '@resumetailor/shared';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import {
  container,
  fact,
  factGapDismissal,
  factRevision,
  factRevisionDecision,
} from '../db/schema/facts.js';
import { DB } from '../jobs/jobs.module.js';

export type ApprovedFact = {
  factId: string;
  revisionId: string;
  containerId: string | null;
  payload: FactPayload;
};

type RevisionRow = typeof factRevision.$inferSelect;
type DecisionRow = typeof factRevisionDecision.$inferSelect;

// The kinds that describe their container, so they can't stand in another one
const HOME: Partial<Record<FactKind, ContainerKind>> = {
  employment: 'job',
  education: 'school',
  project: 'project',
};

function toRevision(
  row: RevisionRow,
  decision: DecisionRow | null,
  newestId: string,
): FactRevisionResponse {
  return {
    id: row.id,
    number: row.number,
    payload: row.payload,
    source: row.source,
    status: decision?.decision ?? (row.id === newestId ? 'pending' : 'superseded'),
    note: decision?.note ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

// The applicant's facts. A fact's content is in its revisions, which never change; a fact is used as
// evidence only through its approved revision, and that stays in use until a newer one is approved.
@Injectable()
export class FactService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async createContainer(
    kind: ContainerKind,
    name: string,
    db: Db | Tx = this.db,
  ): Promise<ContainerResponse> {
    const [row] = await db.insert(container).values({ kind, name }).returning();
    return { id: row!.id, kind: row!.kind, name: row!.name };
  }

  // Makes a container and its first fact together: a refused fact leaves no empty container behind
  async createFactInNew(
    { kind, name }: CreateContainerRequest,
    payload: FactPayload,
    source: FactSource,
  ): Promise<{ factId: string; revisionId: string }> {
    return this.db.transaction(async (tx) => {
      const { id } = await this.createContainer(kind, name, tx);
      return this.createFact(id, payload, source, tx);
    });
  }

  // The new fact is pending
  async createFact(
    containerId: string | null,
    payload: FactPayload,
    source: FactSource,
    db: Db | Tx = this.db,
  ): Promise<{ factId: string; revisionId: string }> {
    return db.transaction(async (tx) => {
      const [parent] =
        containerId === null
          ? []
          : await tx.select().from(container).where(eq(container.id, containerId));
      if (containerId !== null && !parent) {
        throw new BadRequestException(`Unknown container ${containerId}`);
      }
      const home = HOME[payload.kind];
      if (home !== undefined && parent?.kind !== home) {
        throw new BadRequestException(`A fact of kind "${payload.kind}" belongs in a ${home}`);
      }
      const [created] = await tx
        .insert(fact)
        .values({ kind: payload.kind, containerId })
        .returning({ id: fact.id });
      const [revision] = await tx
        .insert(factRevision)
        .values({ factId: created!.id, number: 1, payload, source })
        .returning({ id: factRevision.id });
      return { factId: created!.id, revisionId: revision!.id };
    });
  }

  // Adds a pending revision. The approved one stays in use. With `basedOnRevisionId`, it is refused when
  // the fact has a newer revision than that one.
  async proposeRevision(
    factId: string,
    payload: FactPayload,
    source: FactSource,
    basedOnRevisionId?: string,
    db: Db | Tx = this.db,
  ): Promise<{ revisionId: string }> {
    return db.transaction(async (tx) => {
      const { newest, kind } = await this.lockActive(tx, factId);
      if (payload.kind !== kind) {
        throw new BadRequestException(`This fact is of kind "${kind}", not "${payload.kind}"`);
      }
      if (basedOnRevisionId !== undefined && basedOnRevisionId !== newest.id) {
        throw new ConflictException('This fact was changed since you opened it');
      }
      const [revision] = await tx
        .insert(factRevision)
        .values({
          factId,
          number: newest.number + 1,
          payload,
          source,
          previousRevisionId: newest.id,
        })
        .returning({ id: factRevision.id });
      return { revisionId: revision!.id };
    });
  }

  // Decides a fact's newest revision, once. An approval puts it in use in the same transaction. A free
  // accomplishment that lacks parts can't be approved; anything can be rejected.
  async decide(
    revisionId: string,
    decision: Decision,
    note: string | null = null,
    db: Db | Tx = this.db,
  ): Promise<void> {
    await db.transaction(async (tx) => {
      const [revision] = await tx
        .select({ factId: factRevision.factId })
        .from(factRevision)
        .where(eq(factRevision.id, revisionId));
      if (!revision) {
        throw new NotFoundException(`No revision ${revisionId}`);
      }
      const { newest } = await this.lockActive(tx, revision.factId);
      if (newest.id !== revisionId) {
        throw new ConflictException('This fact was changed since: decide its newest version');
      }
      const missing = decision === 'approved' ? missingPartsText(newest.payload) : null;
      if (missing !== null) {
        throw new UnprocessableEntityException(missing);
      }
      const added = await tx
        .insert(factRevisionDecision)
        .values({ revisionId, decision, note })
        .onConflictDoNothing()
        .returning({ id: factRevisionDecision.id });
      if (added.length === 0) {
        throw new ConflictException('This version was already decided');
      }
      if (decision === 'approved') {
        await tx
          .update(fact)
          .set({ currentRevisionId: revisionId })
          .where(eq(fact.id, revision.factId));
      }
    });
  }

  // The user's answer to what a fact lacks: a new revision, approved, and the gaps they have nothing for, all
  // in one transaction. A refused approval leaves nothing behind.
  async fill(
    factId: string,
    basedOnRevisionId: string,
    payload: FactPayload,
    dismiss: readonly Gap[],
  ): Promise<{ revisionId: string }> {
    return this.db.transaction(async (tx) => {
      const made = await this.proposeRevision(
        factId,
        payload,
        { kind: 'manual' },
        basedOnRevisionId,
        tx,
      );
      await this.decide(made.revisionId, 'approved', null, tx);
      await this.dismissGaps(factId, dismiss, tx);
      return made;
    });
  }

  // These gaps of the fact aren't asked about again. Saying so twice changes nothing.
  async dismissGaps(factId: string, gaps: readonly Gap[], db: Db | Tx = this.db): Promise<void> {
    const [row] = await db.select({ id: fact.id }).from(fact).where(eq(fact.id, factId));
    if (!row) {
      throw new NotFoundException(`No fact ${factId}`);
    }
    if (gaps.length > 0) {
      await db
        .insert(factGapDismissal)
        .values(gaps.map((gap) => ({ factId, gap })))
        .onConflictDoNothing();
    }
  }

  // A retired fact is no longer used, and keeps its history
  async retire(factId: string, db: Db | Tx = this.db): Promise<void> {
    const rows = await db
      .update(fact)
      .set({ status: 'retired' })
      .where(eq(fact.id, factId))
      .returning({ id: fact.id });
    if (rows.length === 0) {
      throw new NotFoundException(`No fact ${factId}`);
    }
  }

  // Every fact of one job, project or school goes into another, and the empty one is deleted
  async mergeContainers(tx: Tx, from: string, into: string): Promise<void> {
    await tx.update(fact).set({ containerId: into }).where(eq(fact.containerId, from));
    await tx.delete(container).where(eq(container.id, from));
  }

  // Holds the record still for a change that rests on all of it: an import and a merge come one after another, and
  // meanwhile no fact is revised, decided or retired
  async lockRecord(tx: Tx): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('record', 0))`);
    await tx.select({ id: fact.id }).from(fact).orderBy(asc(fact.id)).for('update');
  }

  // The only facts that may be used as evidence
  async approvedFacts(db: Db | Tx = this.db): Promise<ApprovedFact[]> {
    return db
      .select({
        factId: fact.id,
        revisionId: factRevision.id,
        containerId: fact.containerId,
        payload: factRevision.payload,
      })
      .from(fact)
      .innerJoin(factRevision, eq(factRevision.id, fact.currentRevisionId))
      .where(eq(fact.status, 'active'))
      .orderBy(asc(fact.createdAt), asc(fact.id));
  }

  async list(): Promise<FactsResponse> {
    // one snapshot, so a fact never refers to a container that isn't in the answer
    return this.db.transaction((tx) => this.record(tx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  // The whole record. `tx` has to give one snapshot.
  async record(tx: Tx): Promise<FactsResponse> {
    const containers = await tx
      .select({ id: container.id, kind: container.kind, name: container.name })
      .from(container)
      .orderBy(asc(container.createdAt), asc(container.id));
    const facts = await tx.select().from(fact).orderBy(asc(fact.createdAt), asc(fact.id));
    const revisions = await tx
      .select()
      .from(factRevision)
      .leftJoin(factRevisionDecision, eq(factRevisionDecision.revisionId, factRevision.id))
      .orderBy(asc(factRevision.number));
    const newest = new Map(revisions.map((row) => [row.fact_revision.factId, row]));
    const byId = new Map(revisions.map((row) => [row.fact_revision.id, row]));
    const view = (row: (typeof revisions)[number], newestId: string) =>
      toRevision(row.fact_revision, row.fact_revision_decision, newestId);
    const comparedWith = (
      last: (typeof revisions)[number],
      current: (typeof revisions)[number] | undefined,
    ): FactPayload | null => {
      const { number, previousRevisionId } = last.fact_revision;
      if (last.fact_revision_decision !== null || number === 1) {
        return null;
      }
      if (current) {
        return current.fact_revision.payload;
      }
      const previous = byId.get(previousRevisionId!)!;
      return previous.fact_revision_decision?.decision === 'rejected'
        ? null
        : previous.fact_revision.payload;
    };
    return {
      containers,
      facts: facts.map((row): FactResponse => {
        const last = newest.get(row.id)!;
        const current =
          row.currentRevisionId === null ? undefined : byId.get(row.currentRevisionId);
        return {
          id: row.id,
          kind: row.kind,
          containerId: row.containerId,
          status: row.status,
          current: current ? view(current, last.fact_revision.id) : null,
          newest: view(last, last.fact_revision.id),
          before: comparedWith(last, current),
        };
      }),
    };
  }

  // Newest first
  async history(factId: string): Promise<FactRevisionResponse[]> {
    const rows = await this.db
      .select()
      .from(factRevision)
      .leftJoin(factRevisionDecision, eq(factRevisionDecision.revisionId, factRevision.id))
      .where(eq(factRevision.factId, factId))
      .orderBy(desc(factRevision.number));
    const [newest] = rows;
    if (!newest) {
      throw new NotFoundException(`No fact ${factId}`);
    }
    return rows.map((row) =>
      toRevision(row.fact_revision, row.fact_revision_decision, newest.fact_revision.id),
    );
  }

  // Locks the fact, so revisions and decisions of one fact come one after another
  private async lockActive(
    tx: Tx,
    factId: string,
  ): Promise<{ kind: FactKind; newest: RevisionRow }> {
    const [row] = await tx.select().from(fact).where(eq(fact.id, factId)).for('update');
    if (!row) {
      throw new NotFoundException(`No fact ${factId}`);
    }
    if (row.status !== 'active') {
      throw new ConflictException('This fact is retired');
    }
    const [newest] = await tx
      .select()
      .from(factRevision)
      .where(eq(factRevision.factId, factId))
      .orderBy(desc(factRevision.number))
      .limit(1);
    return { kind: row.kind, newest: newest! };
  }
}
