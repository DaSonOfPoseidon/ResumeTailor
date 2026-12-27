import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { FactPayload, GapsResponse, RunResponse } from '@resumetailor/shared';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { createLocalJWKSet } from 'jose';
import request from 'supertest';
import { APP_ORIGIN, createTestApp, makeKey, mintToken, testEnv } from '../../test/support/app.js';
import { seedModel, textReply } from '../../test/support/llm.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb } from '../db/client.js';
import { taskModel } from '../db/schema/models.js';
import { LlmService } from '../llm/llm.module.js';
import { runTask } from '../llm/run-task.js';
import { FactService } from './facts.service.js';
import { GapsService } from './gaps.service.js';

const XSRF = 'A'.repeat(43);
const TASK = 'find_details';
const manual = { kind: 'manual' } as const;

type Kind<K extends FactPayload['kind']> = Extract<FactPayload, { kind: K }>;
const did = (text: string, fields: Partial<Kind<'accomplishment'>> = {}): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text,
  use: 'free',
  action: 'did',
  object: 'sample work',
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
  ...fields,
});
const job: FactPayload = {
  kind: 'employment',
  schemaVersion: 1,
  employer: 'Example Works',
  title: 'Engineer',
  location: null,
  period: { start: null, end: null },
};
const project: FactPayload = {
  kind: 'project',
  schemaVersion: 1,
  name: 'Sample Tool',
  period: { start: null, end: null },
  url: null,
};
const school: FactPayload = {
  kind: 'education',
  schemaVersion: 1,
  institution: 'Example College',
  credential: null,
  field: null,
  period: { start: null, end: '2016' },
};
const certificate: FactPayload = {
  kind: 'certification',
  schemaVersion: 1,
  name: 'Sample Certificate',
  issuer: null,
  issued: null,
  expires: null,
};

let testDb: TestDb;
let pg: ReturnType<typeof createDb>;
let app: INestApplication;
let srv: ReturnType<INestApplication['getHttpServer']>;
let facts: FactService;
let token: string;
// one mock per provider, by its locality
let local: MockLanguageModelV4;
let external: MockLanguageModelV4;

// the line that a call asked about
const lineOf = (options: unknown) => /<line>\\n(.*?)\\n<\/line>/.exec(JSON.stringify(options))![1]!;
const nothing = { results: [], skills: [] };
// what is stored for a reply that names nothing
const blank = { results: [], drafts: [], skills: [] };
// a local model that answers by the line it is asked about
const reader = (answer: (line: string) => unknown = () => nothing) =>
  new MockLanguageModelV4({
    doGenerate: async (options) => {
      const reply = await answer(lineOf(options));
      return textReply(typeof reply === 'string' ? reply : JSON.stringify(reply));
    },
  });
const asked = () => local.doGenerateCalls.map(lineOf);

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  pg = createDb(testDb.urls.rt_app);
  const key = await makeKey('kid-1');
  token = await mintToken(key);
  const env = testEnv({ DATABASE_URL: testDb.urls.rt_app });
  app = await createTestApp(env, createLocalJWKSet({ keys: [key.publicJwk] }), {
    database: true,
    configure: (builder) =>
      builder.overrideProvider(LlmService).useValue({
        run: (task: never, input: never, opts: never) =>
          runTask(
            {
              db: pg.db,
              env,
              createModel: (provider) => (provider.locality === 'local' ? local : external),
            },
            task,
            input,
            opts,
          ),
      }),
  });
  srv = app.getHttpServer();
  facts = app.get(FactService);
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pg?.pool.end();
  await testDb?.stop();
});

// every test starts with a record that holds nothing in use
beforeEach(async () => {
  local = reader();
  external = reader();
  await pg.pool.query("UPDATE fact SET status = 'retired'");
  await pg.pool.query('DELETE FROM ai_call_cache');
});

// a post that passes the CSRF check, without an identity
const anonymous = (path: string) =>
  request(srv)
    .post(`/api/${path}`)
    .set('Cookie', `XSRF-TOKEN=${XSRF}`)
    .set('X-XSRF-TOKEN', XSRF)
    .set('Origin', APP_ORIGIN);
const send = (path: string) => anonymous(path).set('cf-access-jwt-assertion', token);
const get = (path: string) =>
  request(srv).get(`/api/${path}`).set('cf-access-jwt-assertion', token);

const gaps = async () => (await get('facts/gaps').expect(200)).body as GapsResponse;
const itemOf = async (factId: string) =>
  (await gaps()).items.find((item) => item.factId === factId);

async function approved(containerId: string | null, payload: FactPayload) {
  const made = await facts.createFact(containerId, payload, manual);
  await facts.decide(made.revisionId, 'approved');
  return made;
}

async function find(): Promise<string> {
  const res = await send('facts/gaps/find').expect(201);
  return (res.body as { runId: string }).runId;
}
async function settled(runId: string): Promise<RunResponse> {
  return vi.waitFor(
    async () => {
      const run = (await get(`runs/${runId}`).expect(200)).body as RunResponse;
      expect(['queued', 'running']).not.toContain(run.status);
      return run;
    },
    { timeout: 40_000, interval: 100 },
  );
}
async function read() {
  const run = await settled(await find());
  expect(run.status).toBe('succeeded');
  return run;
}

describe('the guard', () => {
  const id = randomUUID();

  it('needs a verified identity', async () => {
    await request(srv).get('/api/facts/gaps').expect(403);
    await anonymous('facts/gaps/find').expect(403);
    await anonymous(`facts/${id}/fill`).expect(403);
    await anonymous(`facts/${id}/gaps/dismiss`).expect(403);
  });

  it.each(['facts/gaps/find', `facts/${id}/fill`, `facts/${id}/gaps/dismiss`])(
    'refuses %s without the XSRF token',
    async (path) => {
      await request(srv)
        .post(`/api/${path}`)
        .set('cf-access-jwt-assertion', token)
        .set('Origin', APP_ORIGIN)
        .send({ gaps: [] })
        .expect(403);
    },
  );
});

describe('GET /api/facts/gaps', () => {
  it('has nothing to say of an empty record, and a reading of it is done at once', async () => {
    expect(await gaps()).toEqual({ run: null, items: [] });

    const run = await read();

    expect(await gaps()).toEqual({ run: { id: run.id, status: 'succeeded' }, items: [] });
  });

  it('lists what lacks something in the order of the record', async () => {
    const work = await facts.createContainer('job', 'Example Works');
    const tool = await facts.createContainer('project', 'Sample Tool');
    const college = await facts.createContainer('school', 'Example College');
    // made in another order than they are listed in
    const certified = await approved(null, certificate);
    const studied = await approved(college.id, school);
    const made = await approved(tool.id, did('Made a tool', { skills: ['Go'] }));
    const worked = await approved(work.id, did('Did work'));
    const built = await approved(tool.id, project);
    const held = await approved(work.id, job);

    const { items } = await gaps();

    expect(items.map(({ factId }) => factId)).toEqual(
      [held, worked, built, made, studied, certified].map(({ factId }) => factId),
    );
    expect(items[1]).toEqual({
      factId: worked.factId,
      basedOnRevisionId: worked.revisionId,
      containerId: work.id,
      payload: did('Did work'),
      gaps: ['results', 'skills'],
      suggestion: null,
    });
    expect(items.map((item) => item.gaps)).toEqual([
      ['dates'],
      ['results', 'skills'],
      ['dates', 'link'],
      ['results'],
      ['credential'],
      ['issuer', 'issued'],
    ]);
  });

  it('shows the pending revision, or else the one in use', async () => {
    const changed = await approved(null, did('Old words'));
    const { revisionId: pending } = await facts.proposeRevision(
      changed.factId,
      did('New words'),
      manual,
    );
    const refused = await approved(null, did('Kept words'));
    const { revisionId: rejected } = await facts.proposeRevision(
      refused.factId,
      did('Refused words'),
      manual,
    );
    await facts.decide(rejected, 'rejected');

    expect(await itemOf(changed.factId)).toMatchObject({
      basedOnRevisionId: pending,
      payload: { text: 'New words' },
    });
    expect(await itemOf(refused.factId)).toMatchObject({
      basedOnRevisionId: rejected,
      payload: { text: 'Kept words' },
    });
  });

  it('leaves out what is retired, rejected, complete or dismissed', async () => {
    const retired = await approved(null, did('Retired'));
    await facts.retire(retired.factId);
    const rejected = await facts.createFact(null, did('Rejected'), manual);
    await facts.decide(rejected.revisionId, 'rejected');
    await approved(null, { kind: 'skill_claim', schemaVersion: 1, skill: 'Go', detail: null });
    const dismissed = await approved(null, did('Dismissed'));
    const half = await approved(null, did('Half'));

    await send(`facts/${dismissed.factId}/gaps/dismiss`)
      .send({ gaps: ['results', 'skills'] })
      .expect(204);
    await send(`facts/${half.factId}/gaps/dismiss`)
      .send({ gaps: ['skills'] })
      .expect(204);
    await send(`facts/${half.factId}/gaps/dismiss`)
      .send({ gaps: ['skills'] })
      .expect(204);

    expect((await gaps()).items.map((item) => [item.factId, item.gaps])).toEqual([
      [half.factId, ['results']],
    ]);
  });
});

describe('POST /api/facts/:id/fill', () => {
  it('saves and approves the answer', async () => {
    const { factId, revisionId } = await facts.createFact(null, did('Did work'), manual);

    const res = await send(`facts/${factId}/fill`)
      .send({
        basedOnRevisionId: revisionId,
        payload: did('Did work', { skills: ['Go'] }),
        dismiss: ['results'],
      })
      .expect(201);

    const made = (res.body as { revisionId: string }).revisionId;
    expect(await facts.approvedFacts()).toEqual([
      expect.objectContaining({ factId, revisionId: made }),
    ]);
    expect((await gaps()).items).toEqual([]);
  });

  it('refuses a missing verb, an old revision, a bad body and an unknown fact', async () => {
    const { factId, revisionId } = await facts.createFact(null, did('Did work'), manual);
    const body = { basedOnRevisionId: revisionId, payload: did('Did work'), dismiss: [] };

    const refused = await send(`facts/${factId}/fill`)
      .send({ ...body, payload: did('Did work', { action: null }) })
      .expect(422);
    expect((refused.body as { message: string }).message).toContain('What you did (verb)');
    await send(`facts/${factId}/fill`)
      .send({ ...body, basedOnRevisionId: randomUUID() })
      .expect(409);
    await send(`facts/${factId}/fill`)
      .send({ ...body, dismiss: ['location'] })
      .expect(400);
    await send(`facts/${randomUUID()}/fill`).send(body).expect(404);
    await send(`facts/${randomUUID()}/gaps/dismiss`)
      .send({ gaps: ['skills'] })
      .expect(404);
    await send(`facts/${factId}/gaps/dismiss`).send({}).expect(400);
    expect(await facts.history(factId)).toHaveLength(1);
  });
});

describe('POST /api/facts/gaps/find', () => {
  const python = 'Then cut report time by 30% with a Python script';
  const found = {
    results: [
      {
        type: 'change',
        direction: 'decrease',
        subject: 'report time',
        from: '',
        to: '',
        amount: '30%',
        what: '',
        period: '',
      },
    ],
    skills: ['Python', 'Excel'],
  };

  it('reads the lines that lack results or skills, once each', async () => {
    await seedModel(pg.db, TASK);
    local = reader((line) => (line === python ? found : nothing));
    const script = await approved(null, did(python));
    const quoted = await approved(
      null,
      did('Quoted words', { use: 'quote_only', action: null, object: null }),
    );
    // one that waits is read too
    await facts.createFact(null, did('Waits', { skills: ['Go'], action: null }), manual);
    const dismissed = await approved(null, did('Not asked'));
    await facts.dismissGaps(dismissed.factId, ['results', 'skills']);
    await approved(null, certificate);

    await read();

    expect(asked()).toEqual([python, 'Quoted words', 'Waits']);
    expect((await itemOf(script.factId))!.suggestion).toEqual({
      results: [],
      // the reply's "decrease" isn't kept: the user says which way it went
      drafts: [{ type: 'change', direction: null, subject: 'report time', by: 30, unit: '%' }],
      skills: [
        // and not "Excel", which the line doesn't name
        { name: 'Python', sure: true },
      ],
    });
    expect((await itemOf(quoted.factId))!.suggestion).toEqual(blank);
    // what a suggestion holds is no fact: nothing of the record has changed
    const inUse = await facts.approvedFacts();
    expect(inUse.find(({ factId }) => factId === script.factId)!.payload).toEqual(did(python));

    await read();

    expect(local.doGenerateCalls).toHaveLength(3);
  });

  it('reads a changed line again, and shows nothing that was read from the old one', async () => {
    await seedModel(pg.db, TASK);
    const { factId } = await approved(null, did('First words'));
    await read();
    expect((await itemOf(factId))!.suggestion).toEqual(blank);

    await facts.proposeRevision(factId, did('Second words'), manual);
    expect((await itemOf(factId))!.suggestion).toBeNull();
    await read();

    expect(asked()).toEqual(['First words', 'Second words']);
    expect((await itemOf(factId))!.suggestion).toEqual(blank);
  });

  it('keeps a line with a reply of no use open, and goes on', async () => {
    await seedModel(pg.db, TASK, { revision: { malformedRetries: 0 } });
    local = reader((line) =>
      line === 'Bad line' ? 'not JSON' : { results: [], skills: ['Good'] },
    );
    const bad = await approved(null, did('Bad line'));
    const good = await approved(null, did('Good line'));

    await read();

    expect((await itemOf(bad.factId))!.suggestion).toBeNull();
    expect((await itemOf(good.factId))!.suggestion).toEqual({
      results: [],
      drafts: [],
      skills: [{ name: 'Good', sure: false }],
    });
    // the next reading asks about it again, and says that this one line got no answer
    const again = await settled(await find());
    expect(again.status).toBe('failed');
    expect(again.steps[0]!.error).toMatch(/no usable answer for any line that it was asked about/);
    local = reader();
    await read();
    expect(asked()).toEqual(['Bad line']);
    expect((await itemOf(bad.factId))!.suggestion).toEqual(blank);
  });

  it('says so when no line could be read, and reads them at the next try', async () => {
    await seedModel(pg.db, TASK, { revision: { malformedRetries: 0 } });
    local = reader(() => 'not JSON');
    const first = await approved(null, did('First'));
    await approved(null, did('Second'));

    const run = await settled(await find());

    expect(run.status).toBe('failed');
    expect(run.steps[0]!.error).toMatch(/no usable answer for any line that it was asked about/);
    // once each: the job isn't retried for it
    expect(asked()).toEqual(['First', 'Second']);
    expect((await itemOf(first.factId))!.suggestion).toBeNull();
    local = reader();
    await read();
    expect(asked()).toEqual(['First', 'Second']);
  });

  it('goes on where it was after a failed attempt', async () => {
    await seedModel(pg.db, TASK);
    let outages = 1;
    local = reader((line) => {
      if (line === 'Second' && outages-- > 0) {
        throw new APICallError({
          message: 'the model is away',
          url: 'http://localhost:11434',
          requestBodyValues: {},
          statusCode: 503,
          isRetryable: true,
        });
      }
      return nothing;
    });
    await approved(null, did('First'));
    await approved(null, did('Second'));

    await read();

    expect(asked()).toEqual(['First', 'Second', 'Second']);
  });

  it('stops after an hour and succeeds, and the next reading goes on there', async () => {
    await seedModel(pg.db, TASK);
    const service = app.get(GapsService);
    const clock = service.clock;
    let now = 0;
    service.clock = () => now;
    // one millisecond short of the hour after the first line, and the hour after the second
    const takes: Record<string, number> = { First: 60 * 60_000 - 1, Second: 1 };
    local = reader((line) => {
      now += takes[line] ?? 0;
      return nothing;
    });
    await approved(null, did('First'));
    await approved(null, did('Second'));
    const third = await approved(null, did('Third'));

    try {
      await read();

      expect(asked()).toEqual(['First', 'Second']);
      expect((await itemOf(third.factId))!.suggestion).toBeNull();
      local = reader();
      // the hour is that of each attempt
      await read();
      expect(asked()).toEqual(['Third']);
    } finally {
      service.clock = clock;
    }
  });

  it('says so when the hour went by without any usable answer', async () => {
    await seedModel(pg.db, TASK, { revision: { malformedRetries: 0 } });
    const service = app.get(GapsService);
    const clock = service.clock;
    let now = 0;
    service.clock = () => now;
    local = reader(() => {
      now += 60 * 60_000;
      return 'not JSON';
    });
    await approved(null, did('First'));
    await approved(null, did('Second'));

    try {
      const run = await settled(await find());

      expect(run.status).toBe('failed');
      expect(run.steps[0]!.error).toMatch(/no usable answer for any line that it was asked about/);
      expect(asked()).toEqual(['First']);
    } finally {
      service.clock = clock;
    }
  });

  it('reads a line that got no answer after the others at the next try', async () => {
    await seedModel(pg.db, TASK, { revision: { malformedRetries: 0 } });
    // a call that fails for good, and one whose reply is of no use
    let refuses = true;
    local = reader((line) => {
      if (line === 'Refused' && refuses) {
        throw new APICallError({
          message: 'the line is too much',
          url: 'http://localhost:11434',
          requestBodyValues: {},
          statusCode: 400,
          isRetryable: false,
        });
      }
      return line === 'Garbled' ? 'not JSON' : nothing;
    });
    await approved(null, did('Garbled'));
    await approved(null, did('Refused'));
    const last = await approved(null, did('Last'));

    expect((await settled(await find())).status).toBe('failed');
    expect(asked()).toEqual(['Garbled', 'Refused']);

    expect((await settled(await find())).status).toBe('failed');
    expect(asked()).toEqual(['Garbled', 'Refused', 'Last', 'Garbled', 'Refused']);
    expect((await itemOf(last.factId))!.suggestion).toEqual(blank);
    refuses = false;
  });

  it('is started once, however often it is asked for, and can be cancelled', async () => {
    await seedModel(pg.db, TASK);
    // the call for the second line ends as a real one does: when the cancelled job aborts it
    local = new MockLanguageModelV4({
      doGenerate: async (options) => {
        if (lineOf(options) === 'Second') {
          await new Promise((_, reject) =>
            options.abortSignal!.addEventListener('abort', () =>
              reject(options.abortSignal!.reason as Error),
            ),
          );
        }
        return textReply(JSON.stringify(nothing));
      },
    });
    const first = await approved(null, did('First'));
    const second = await approved(null, did('Second'));
    await approved(null, did('Third'));

    // the lock that a start takes is held until both starts wait for it
    const holder = await pg.pool.connect();
    await holder.query('BEGIN');
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('find_details', 0))");
    const both = Promise.all([send('facts/gaps/find'), send('facts/gaps/find')]);
    await vi.waitFor(
      async () => {
        const { rows } = await holder.query(
          "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
        );
        expect(rows).toHaveLength(2);
      },
      { timeout: 10_000 },
    );
    await holder.query('COMMIT');
    holder.release();
    const starts = await both;
    expect(starts.map(({ status }) => status).sort()).toEqual([201, 409]);
    const { runId } = starts.find(({ status }) => status === 201)!.body as { runId: string };
    await vi.waitFor(() => expect(asked()).toContain('Second'), { timeout: 20_000 });

    expect((await gaps()).run).toEqual({ id: runId, status: 'running' });
    await send(`runs/${runId}/cancel`).expect(204);

    expect((await settled(runId)).status).toBe('cancelled');
    expect((await itemOf(first.factId))!.suggestion).toEqual(blank);
    // the next reading takes what is left
    local = reader();
    await read();
    expect(asked()).toEqual(['Second', 'Third']);
    expect((await itemOf(second.factId))!.suggestion).toEqual(blank);
  });

  async function fails(message: RegExp) {
    await approved(null, did('Did work'));

    const run = await settled(await find());

    expect(run.status).toBe('failed');
    expect(run.steps[0]!.error).toMatch(message);
    expect(local.doGenerateCalls).toHaveLength(0);
    expect(external.doGenerateCalls).toHaveLength(0);
  }
  const outside = () => ({
    provider: {
      name: `outside-${randomUUID()}`,
      kind: 'anthropic' as const,
      locality: 'external' as const,
      baseUrl: null,
    },
  });

  it('fails without a model for the task', async () => {
    await pg.db.delete(taskModel).where(eq(taskModel.taskName, TASK));

    await fails(/No model is configured/);
  });

  it('sends nothing to an external model', async () => {
    await seedModel(pg.db, TASK, outside());

    await fails(/only on a model on your network/);
  });

  it('asks no model when a fallback is external', async () => {
    const fallback = await seedModel(pg.db, 'an_outside_task', outside());
    await seedModel(pg.db, TASK);
    await pg.db
      .update(taskModel)
      .set({ fallbackModelConfigIds: [fallback.configId] })
      .where(eq(taskModel.taskName, TASK));

    await fails(/only on a model on your network/);
    await pg.db
      .update(taskModel)
      .set({ fallbackModelConfigIds: [] })
      .where(eq(taskModel.taskName, TASK));
  });
});
