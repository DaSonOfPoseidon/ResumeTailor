import { randomUUID } from 'node:crypto';
import { UnprocessableEntityException } from '@nestjs/common';
import type { FactPayload } from '@resumetailor/shared';
import { eq } from 'drizzle-orm';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb } from '../db/client.js';
import { fact, factGapDismissal } from '../db/schema/facts.js';
import { FactService } from './facts.service.js';

let testDb: TestDb;
let pg: ReturnType<typeof createDb>;
let facts: FactService;
const manual = { kind: 'manual' } as const;

const skill = (name: string): FactPayload => ({
  kind: 'skill_claim',
  schemaVersion: 1,
  skill: name,
  detail: null,
});
const done = (
  parts: Partial<Extract<FactPayload, { kind: 'accomplishment' }>> = {},
): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Wrote a sample tool',
  use: 'free',
  action: 'wrote',
  object: 'a sample tool',
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
  ...parts,
});
const employment: FactPayload = {
  kind: 'employment',
  schemaVersion: 1,
  employer: 'Example Works',
  title: 'Engineer',
  location: null,
  period: { start: '2020', end: 'present' },
};

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  pg = createDb(testDb.urls.rt_app);
  facts = new FactService(pg.db);
}, 180_000);

afterAll(async () => {
  await pg?.pool.end();
  await testDb?.stop();
});

const inUse = async (factId: string) =>
  (await facts.approvedFacts()).find((row) => row.factId === factId);
const viewOf = async (factId: string) =>
  (await facts.list()).facts.find((row) => row.id === factId)!;

describe('revisions', () => {
  it('uses a fact only once a revision is approved, and that one until the next approval', async () => {
    const { factId, revisionId: first } = await facts.createFact(null, skill('Go'), manual);
    expect(await inUse(factId)).toBeUndefined();
    expect(await viewOf(factId)).toMatchObject({ current: null, newest: { status: 'pending' } });

    await facts.decide(first, 'approved');
    expect(await inUse(factId)).toEqual({
      factId,
      revisionId: first,
      containerId: null,
      payload: skill('Go'),
    });

    const { revisionId: second } = await facts.proposeRevision(factId, skill('Golang'), manual);
    expect((await inUse(factId))?.revisionId).toBe(first);
    expect(await viewOf(factId)).toMatchObject({
      current: { id: first, status: 'approved' },
      newest: { id: second, status: 'pending', number: 2 },
    });

    await facts.decide(second, 'rejected', 'not my words');
    expect((await inUse(factId))?.revisionId).toBe(first);

    const { revisionId: third } = await facts.proposeRevision(factId, skill('Go 1.23'), manual);
    await facts.decide(third, 'approved');
    expect((await inUse(factId))?.revisionId).toBe(third);
    expect(
      (await facts.history(factId)).map(({ number, status, note }) => [number, status, note]),
    ).toEqual([
      [3, 'approved', null],
      [2, 'rejected', 'not my words'],
      [1, 'approved', null],
    ]);
  });

  it('decides only the newest revision, and only once', async () => {
    const { factId, revisionId: first } = await facts.createFact(null, skill('Rust'), manual);
    const { revisionId: second } = await facts.proposeRevision(factId, skill('Rust 2'), manual);
    await expect(facts.decide(first, 'approved')).rejects.toThrow(/changed since/);
    expect((await facts.history(factId))[1]).toMatchObject({ id: first, status: 'superseded' });

    const results = await Promise.allSettled([
      facts.decide(second, 'approved'),
      facts.decide(second, 'rejected'),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    await expect(facts.decide(randomUUID(), 'approved')).rejects.toThrow(/No revision/);
  });

  it.each([
    [{ action: null }, 'fill in “What you did (verb)”, or'],
    [{ object: null }, 'fill in “What it was”, or'],
    [{ action: null, object: null }, 'fill in “What you did (verb)” and “What it was”, or'],
  ])('approves no free accomplishment with missing parts: %o', async (parts, named) => {
    const { factId, revisionId } = await facts.createFact(null, done(parts), manual);
    const refused = await facts.decide(revisionId, 'approved').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(UnprocessableEntityException);
    expect((refused as Error).message).toContain(named);
    expect((refused as Error).message).toContain('“Quote only”');
    // nothing was decided, so it can still be turned down
    expect(await viewOf(factId)).toMatchObject({ current: null, newest: { status: 'pending' } });
    await facts.decide(revisionId, 'rejected');
  });

  it('approves a line that is only quoted without parts, and asks for them once it is free', async () => {
    const bare = { action: null, object: null };
    const { factId, revisionId } = await facts.createFact(
      null,
      done({ ...bare, use: 'quote_only' }),
      manual,
    );
    await facts.decide(revisionId, 'approved');
    const { revisionId: freed } = await facts.proposeRevision(factId, done(bare), manual);
    await expect(facts.decide(freed, 'approved')).rejects.toThrow(/fill in/);
    expect((await inUse(factId))?.revisionId).toBe(revisionId);
    const { revisionId: filled } = await facts.proposeRevision(factId, done(), manual);
    await facts.decide(filled, 'approved');
    expect((await inUse(factId))?.revisionId).toBe(filled);
  });

  it('refuses an edit of a revision that is no longer the newest', async () => {
    const { factId, revisionId } = await facts.createFact(null, skill('SQL'), manual);
    const edits = await Promise.allSettled(
      ['SQL a', 'SQL b'].map((name) =>
        facts.proposeRevision(factId, skill(name), manual, revisionId),
      ),
    );
    expect(edits.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await facts.history(factId)).toHaveLength(2);
  });

  it('takes a retired fact out of use and accepts no more changes to it', async () => {
    const { factId, revisionId } = await facts.createFact(null, skill('Perl'), manual);
    await facts.decide(revisionId, 'approved');
    const { revisionId: pending } = await facts.proposeRevision(factId, skill('Perl 5'), manual);
    await facts.retire(factId);
    expect(await inUse(factId)).toBeUndefined();
    await expect(facts.proposeRevision(factId, skill('x'), manual)).rejects.toThrow(/retired/);
    await expect(facts.decide(pending, 'approved')).rejects.toThrow(/retired/);
    expect(await facts.history(factId)).toHaveLength(2);
    await expect(facts.retire(randomUUID())).rejects.toThrow(/No fact/);
  });

  it('keeps the kind of a fact, and puts a job where it belongs', async () => {
    const { factId } = await facts.createFact(null, skill('C'), manual);
    await expect(facts.proposeRevision(factId, employment, manual)).rejects.toThrow(/kind/);
    const school = await facts.createContainer('school', 'Example College');
    const job = await facts.createContainer('job', 'Example Works');
    await expect(facts.createFact(null, employment, manual)).rejects.toThrow(/belongs in a job/);
    await expect(facts.createFact(school.id, employment, manual)).rejects.toThrow(
      /belongs in a job/,
    );
    await expect(facts.createFact(randomUUID(), skill('C'), manual)).rejects.toThrow(/Unknown/);
    await expect(facts.createFact(job.id, employment, manual)).resolves.toBeDefined();
  });

  it('puts the fact of a project in a project, and nowhere else', async () => {
    const tool: FactPayload = {
      kind: 'project',
      schemaVersion: 1,
      name: 'Sample Tool',
      period: { start: '2022', end: 'present' },
      url: 'https://code.example.org/sample/tool',
    };
    const job = await facts.createContainer('job', 'Example Works');
    const school = await facts.createContainer('school', 'Example College');
    const project = await facts.createContainer('project', 'Sample Tool');
    for (const containerId of [null, job.id, school.id]) {
      await expect(facts.createFact(containerId, tool, manual)).rejects.toThrow(
        /belongs in a project/,
      );
    }
    await expect(facts.createFact(project.id, employment, manual)).rejects.toThrow(
      /belongs in a job/,
    );
    const { factId, revisionId } = await facts.createFact(project.id, tool, manual);
    await facts.decide(revisionId, 'approved');
    expect(await inUse(factId)).toEqual({
      factId,
      revisionId,
      containerId: project.id,
      payload: tool,
    });
  });

  it("can't be pointed at another fact's revision", async () => {
    const a = await facts.createFact(null, skill('A'), manual);
    const b = await facts.createFact(null, skill('B'), manual);
    const moved = pg.db
      .update(fact)
      .set({ currentRevisionId: b.revisionId })
      .where(eq(fact.id, a.factId));
    await expect(moved).rejects.toMatchObject({
      cause: { constraint: 'fact_current_revision_fk' },
    });
  });
});

describe('what a waiting change is compared with', () => {
  const beforeOf = async (factId: string) => (await viewOf(factId)).before;
  async function inUseAs(name: string) {
    const { factId, revisionId } = await facts.createFact(null, skill(name), manual);
    await facts.decide(revisionId, 'approved');
    return factId;
  }

  it('is nothing while the first version waits, and once it is decided', async () => {
    const { factId, revisionId } = await facts.createFact(null, skill('Go'), manual);
    expect(await beforeOf(factId)).toBeNull();
    await facts.decide(revisionId, 'approved');
    expect(await beforeOf(factId)).toBeNull();
  });

  it('is the version in use, also where the waiting one replaced another', async () => {
    const factId = await inUseAs('Go');
    await facts.proposeRevision(factId, skill('Golang'), manual);
    expect(await beforeOf(factId)).toEqual(skill('Go'));
    await facts.proposeRevision(factId, skill('Go 1.23'), manual);
    expect(await beforeOf(factId)).toEqual(skill('Go'));
  });

  it('is the version just before the newest where nothing is in use', async () => {
    const { factId } = await facts.createFact(null, skill('Go'), manual);
    await facts.proposeRevision(factId, skill('Golang'), manual);
    expect(await beforeOf(factId)).toEqual(skill('Go'));
    await facts.proposeRevision(factId, skill('Go 1.23'), manual);
    expect(await beforeOf(factId)).toEqual(skill('Golang'));
  });

  it('is nothing where nothing is in use and the version before was rejected', async () => {
    const { factId, revisionId } = await facts.createFact(null, skill('Go'), manual);
    await facts.decide(revisionId, 'rejected');
    await facts.proposeRevision(factId, skill('Golang'), manual);
    expect(await beforeOf(factId)).toBeNull();
  });

  it('is nothing once the change is rejected', async () => {
    const factId = await inUseAs('Go');
    const { revisionId } = await facts.proposeRevision(factId, skill('Golang'), manual);
    await facts.decide(revisionId, 'rejected');
    expect(await beforeOf(factId)).toBeNull();
  });
});

describe('filling the gaps', () => {
  const bare = done({ action: null });
  const dismissedOf = async (factId: string) =>
    (await pg.db.select().from(factGapDismissal).where(eq(factGapDismissal.factId, factId)))
      .map(({ gap }) => gap)
      .sort();

  it('saves an approved revision and what has nothing to add, in one step', async () => {
    const { factId, revisionId: first } = await facts.createFact(null, bare, manual);

    const { revisionId } = await facts.fill(factId, first, done(), ['results', 'skills']);

    expect(await viewOf(factId)).toMatchObject({
      current: { id: revisionId, number: 2, status: 'approved', source: manual },
      newest: { id: revisionId },
    });
    expect((await inUse(factId))?.payload).toEqual(done());
    expect(await dismissedOf(factId)).toEqual(['results', 'skills']);
  });

  it.each([
    [
      'a verb is still missing',
      (id: string, first: string) => facts.fill(id, first, bare, ['skills']),
      /fill in “What you did \(verb\)”/,
    ],
    [
      'the fact was changed since',
      (id: string) => facts.fill(id, randomUUID(), done(), ['skills']),
      /changed since/,
    ],
    [
      'the kind is another',
      (id: string, first: string) => facts.fill(id, first, employment, ['skills']),
      /kind/,
    ],
  ])('leaves nothing behind when %s', async (_, fill, message) => {
    const { factId, revisionId } = await facts.createFact(null, bare, manual);

    await expect(fill(factId, revisionId)).rejects.toThrow(message);

    expect(await facts.history(factId)).toHaveLength(1);
    expect(await inUse(factId)).toBeUndefined();
    expect(await dismissedOf(factId)).toEqual([]);
  });

  it('refuses a retired fact', async () => {
    const { factId, revisionId } = await facts.createFact(null, done(), manual);
    await facts.retire(factId);

    await expect(facts.fill(factId, revisionId, done(), ['skills'])).rejects.toThrow(/retired/);
    expect(await dismissedOf(factId)).toEqual([]);
  });

  it('keeps a dismissal once, and the ones before it', async () => {
    const { factId } = await facts.createFact(null, done(), manual);

    await facts.dismissGaps(factId, ['skills']);
    await facts.dismissGaps(factId, ['skills', 'results', 'results']);
    await facts.dismissGaps(factId, []);

    expect(await dismissedOf(factId)).toEqual(['results', 'skills']);
    await expect(facts.dismissGaps(randomUUID(), ['skills'])).rejects.toThrow(/No fact/);
  });
});
