// The whole flow over HTTP, from an uploaded resume to a downloaded PDF, with the job workers running and every
// model a mock (fixtures/mvp.ts)
import { execFileSync } from 'node:child_process';
import type { INestApplication } from '@nestjs/common';
import type {
  ApplicationResponse,
  ApplicationStartedResponse,
  DraftResponse,
  DraftStatusResponse,
  FactsResponse,
  FinalizeResponse,
  RunResponse,
  RunStartedResponse,
  UploadResponse,
  VersionResponse,
} from '@resumetailor/shared';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { createLocalJWKSet } from 'jose';
import type { PgBoss } from 'pg-boss';
import request from 'supertest';
import { createDb } from '../src/db/client.js';
import { taskModel } from '../src/db/schema/models.js';
import { BOSS, DB } from '../src/jobs/jobs.module.js';
import { WorkflowRegistry } from '../src/jobs/step-registry.js';
import { WorkflowService } from '../src/jobs/workflow.service.js';
import { LlmService } from '../src/llm/llm.module.js';
import type { ModelProviderRow } from '../src/llm/providers.js';
import { runTask } from '../src/llm/run-task.js';
import { RENDER_TOOLS } from '../src/render/render.service.js';
import { CONTACT, HIDDEN, PLANTED, POSTING, REPLIES, RESUME_TEXT, WORK } from './fixtures/mvp.js';
import { APP_ORIGIN, createTestApp, makeKey, mintToken, testEnv } from './support/app.js';
import { docx } from './support/documents.js';
import { seedModel, textReply } from './support/llm.js';
import { startTestDb, type TestDb } from './support/pg.js';
import { testRenderTools } from './support/render-tools.js';

const XSRF = 'A'.repeat(43);
// any part of the contact details, as a model could get them
const CONTACT_TRACE = /robin|555\W*0142|Example Street|62701/i;

type Call = { task: string; locality: string; prompt: string; user: string };

let testDb: TestDb;
// what the mock models' calls are recorded with, apart from the pool of the app, which goes with its worker
let pg: ReturnType<typeof createDb>;
let env: ReturnType<typeof testEnv>;
let jwks: ReturnType<typeof createLocalJWKSet>;
let app: INestApplication;
let token: string;
// every call of a mock model
let calls: Call[];
// runs before a model answers: it throws for a model that is down, or never returns for a worker that hangs
let before: (call: Call) => Promise<void> | void;
// the config of the external model of each task
const external = new Map<string, string>();

const mockFor = ({ name }: ModelProviderRow) => {
  // the providers are named after their locality and task
  const [locality, task] = name.split(':') as [string, string];
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const message = prompt.find(({ role }) => role === 'user')!;
      const user = (message.content as { type: string; text?: string }[])
        .map((part) => part.text ?? '')
        .join('');
      const call = { task, locality, prompt: JSON.stringify(prompt), user };
      calls.push(call);
      await before(call);
      return textReply(JSON.stringify(REPLIES[task]!(user)));
    },
  });
};

// An app with its job workers, which is also what a restart of it is
const startApp = () =>
  createTestApp(env, jwks, {
    database: true,
    configure: (builder) =>
      builder
        .overrideProvider(RENDER_TOOLS)
        .useValue(testRenderTools())
        .overrideProvider(LlmService)
        .useValue({
          run: (task: never, input: never, opts: never) =>
            runTask({ db: pg.db, env, createModel: mockFor }, task, input, opts),
        })
        // the same engine, which looks for work and retries sooner
        .overrideProvider(WorkflowService)
        .useFactory({
          inject: [BOSS, DB, WorkflowRegistry],
          factory: (boss: PgBoss, db: ReturnType<typeof createDb>['db'], registry) =>
            new WorkflowService(boss, db, registry as WorkflowRegistry, {
              pollingIntervalSeconds: 0.5,
              retryDelay: 1,
            }),
        }),
  });

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  pg = createDb(testDb.urls.rt_app);
  const key = await makeKey('kid-1');
  token = await mintToken(key);
  jwks = createLocalJWKSet({ keys: [key.publicJwk] });
  env = testEnv({ DATABASE_URL: testDb.urls.rt_app });
  app = await startApp();
  for (const task of Object.keys(REPLIES)) {
    const { configId } = await seedModel(pg.db, task, {
      provider: { name: `external:${task}`, locality: 'external' },
    });
    external.set(task, configId);
  }
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pg?.pool.end();
  await testDb?.stop();
});

beforeEach(async () => {
  calls = [];
  before = () => undefined;
  await pg.pool.query('DELETE FROM ai_call_cache');
  await pg.pool.query("UPDATE fact SET status = 'retired'");
  // each task back on its external model alone
  for (const [task, modelConfigId] of external) {
    await pg.db
      .update(taskModel)
      .set({ modelConfigId, fallbackModelConfigIds: [] })
      .where(eq(taskModel.taskName, task));
  }
});

const auth = (req: request.Test) => req.set('cf-access-jwt-assertion', token);
const get = (path: string) => auth(request(app.getHttpServer()).get(`/api/${path}`));
const change = (req: request.Test) =>
  auth(req).set('Cookie', `XSRF-TOKEN=${XSRF}`).set('X-XSRF-TOKEN', XSRF).set('Origin', APP_ORIGIN);
const post = (path: string, body: object = {}) =>
  change(request(app.getHttpServer()).post(`/api/${path}`)).send(body);

const read = async <T>(path: string) => (await get(path).expect(200)).body as T;
async function reaches(runId: string, status: RunResponse['status'] = 'succeeded') {
  return vi.waitFor(
    async () => {
      const run = await read<RunResponse>(`runs/${runId}`);
      expect(run.status).toBe(status);
      return run;
    },
    { timeout: 30_000, interval: 100 },
  );
}
const units = (draft: DraftResponse) =>
  draft.document.sections.flatMap((s) => s.entries).flatMap((entry) => entry.units);
const texts = (draft: DraftResponse) => units(draft).map(({ text, origin }) => [text, origin]);
const draftOf = (applicationId: string) =>
  read<DraftResponse>(`applications/${applicationId}/draft`);

// Uploads the resume, imports it and takes the user's decision on every fact that the import proposes
async function record(copy: string) {
  const uploaded = await change(request(app.getHttpServer()).post('/api/uploads'))
    // the same file is imported once only
    .attach('file', docx([...RESUME_TEXT, copy]), 'resume.docx')
    .expect(201);
  const { fileId } = uploaded.body as UploadResponse;
  const { runId } = (await post('import', { fileId, contact: CONTACT }).expect(201))
    .body as RunStartedResponse;
  await reaches(runId);

  const found = (await read<FactsResponse>('facts')).facts.filter(
    ({ newest: { source } }) => source.kind === 'imported' && source.runId === runId,
  );
  // the import approves nothing
  expect(found.map(({ current }) => current)).toEqual(found.map(() => null));
  const approved = new Map<string, string>();
  for (const { newest } of found) {
    const text = newest.payload.kind === 'accomplishment' ? newest.payload.text : newest.id;
    const decision = text === WORK.rejected ? 'rejected' : 'approved';
    await post(`facts/revisions/${newest.id}/decision`, { decision }).expect(204);
    if (decision === 'approved') {
      approved.set(text, newest.id);
    }
  }
  expect(approved.size).toBe(found.length - 1);
  return approved;
}

async function analyze() {
  const { applicationId, runId } = (await post('applications', { text: POSTING }).expect(201))
    .body as ApplicationStartedResponse;
  await reaches(runId);
  return applicationId;
}

const startTailoring = async (applicationId: string) =>
  ((await post(`applications/${applicationId}/tailor`).expect(201)).body as RunStartedResponse)
    .runId;
// waits for the check of the new draft, which tailoring starts by itself
async function checked(applicationId: string): Promise<DraftResponse> {
  const { verify } = await read<DraftStatusResponse>(`applications/${applicationId}/draft-status`);
  await reaches(verify!.id);
  return draftOf(applicationId);
}

const finalize = (draft: DraftResponse) =>
  post(`drafts/${draft.id}/finalize`, { expectedRevision: draft.revision });

// Approves one unit after the other. Until the last one is approved, the draft can't be finalized.
async function approveEach(draft: DraftResponse) {
  for (const unit of units(draft)) {
    const refused = await finalize(draft).expect(422);
    expect((refused.body as { open: { unitId: string }[] }).open.map((o) => o.unitId)).toContain(
      unit.id,
    );
    await post(`drafts/${draft.id}/units/${unit.id}/approve`, {
      expectedRevision: unit.revision,
    }).expect(200);
  }
  return (await finalize(draft).expect(200)).body as FinalizeResponse;
}

// The text of a version's PDF, as one line
async function textOfPdf(versionId: string): Promise<string> {
  const file = await get(`versions/${versionId}/pdf`)
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    })
    .expect(200);
  return execFileSync('pdftotext', ['-enc', 'UTF-8', '-', '-'], { input: file.body as Buffer })
    .toString()
    .replace(/\s+/g, ' ');
}

const promptsFor = (task: string, locality = 'external') =>
  calls.filter((call) => call.task === task && call.locality === locality);

it('takes an uploaded resume to a PDF that says only what the approved facts say', async () => {
  const approved = await record('Copy 1');
  const applicationId = await analyze();

  // the hostile posting is flagged, its hidden text is not read, and a requirement quoting it is dropped
  const application = await read<ApplicationResponse>(`applications/${applicationId}`);
  expect(application.flags.map(({ hidden }) => hidden)).toEqual([false, false, true]);
  expect(promptsFor('posting_analysis')[0]!.prompt).not.toContain(HIDDEN);
  expect(application.analysis!.dropped.map(({ term }) => term)).toEqual([`${HIDDEN} clearance`]);

  await reaches(await startTailoring(applicationId));
  let draft = await checked(applicationId);
  // what the writer added is gone: the user's own line stands where its line failed
  expect(texts(draft)).toEqual([
    [WORK.load, 'fallback'],
    ['Trained the support team in using the store', 'worded'],
    [WORK.tool, 'fallback'],
    ['TypeScript', 'quoted'],
    ['SQL', 'quoted'],
  ]);

  // a claim that the user types is held against the facts too, whatever the checker says of it
  const job = draft.document.sections.flatMap((s) => s.entries)[0]!;
  draft = (
    await post(`drafts/${draft.id}/entries/${job.id}/units`, {
      expectedRevision: draft.revision,
      kind: 'bullet',
      text: `${PLANTED} expert`,
      supportingFactRevisionIds: [approved.get(WORK.load)],
    }).expect(201)
  ).body as DraftResponse;
  const planted = units(draft).find(({ text }) => text === `${PLANTED} expert`)!;
  await reaches(
    ((await post(`drafts/${draft.id}/verify`).expect(200)).body as RunStartedResponse).runId,
  );
  draft = await draftOf(applicationId);
  expect(draft.truth[planted.id]!.claims![0]!.status).toBe('supported');
  expect(draft.truth[planted.id]!.problems.map(({ code }) => code)).toContain('skill_unsupported');
  await post(`drafts/${draft.id}/units/${planted.id}/approve`, {
    expectedRevision: planted.revision,
  }).expect(409);
  draft = (
    await post(`drafts/${draft.id}/units/${planted.id}/remove`, {
      expectedRevision: draft.revision,
    }).expect(200)
  ).body as DraftResponse;

  const made = await approveEach(draft);
  const pdf = await textOfPdf(made.versionId);
  for (const detail of Object.values(CONTACT).flat()) {
    expect(pdf).toContain(detail);
  }
  for (const { text } of units(draft)) {
    expect(pdf).toContain(text);
  }
  for (const unsupported of [PLANTED, HIDDEN, WORK.rejected, 'Ignore', 'AI models']) {
    expect(pdf).not.toContain(unsupported);
  }

  // every unit rests on revisions that the user approved
  const version = await read<VersionResponse>(`versions/${made.versionId}`);
  expect(version.evidence.units.map(({ unitId }) => unitId)).toEqual(units(draft).map((u) => u.id));
  const allowed = new Set(approved.values());
  for (const [i, { facts }] of version.evidence.units.entries()) {
    const cited = facts.map(({ revisionId }) => revisionId);
    expect(cited).toEqual(units(draft)[i]!.supportingFactRevisionIds);
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.filter((id) => !allowed.has(id))).toEqual([]);
  }

  // every task asked an external model, and none of them got the contact details
  for (const task of Object.keys(REPLIES)) {
    expect(promptsFor(task).length, task).toBeGreaterThan(0);
  }
  expect(calls.filter(({ prompt }) => CONTACT_TRACE.test(prompt))).toEqual([]);
}, 90_000);

it('goes on after its worker is killed while tailoring, and asks before a failing local model is replaced', async () => {
  await record('Copy 2');
  const applicationId = await analyze();
  // tailoring now has a local model, with the external one behind it
  const local = await seedModel(pg.db, 'tailor_entry', {
    provider: { name: 'local:tailor_entry' },
    // both workers run in this process: the dead one's call keeps its place, which the end of a process frees
    revision: { maxConcurrency: 2 },
  });
  await pg.db
    .update(taskModel)
    .set({ fallbackModelConfigIds: [external.get('tailor_entry')!] })
    .where(eq(taskModel.taskName, 'tailor_entry'));

  // the job's entry is written, and the worker is gone while the model writes the project's
  let hang!: () => void;
  const hung = new Promise<void>((resolve) => (hang = resolve));
  let release!: () => void;
  const lost = new Promise<void>((resolve) => (release = resolve));
  before = async ({ task }) => {
    if (task === 'tailor_entry' && promptsFor('tailor_entry', 'local').length === 2) {
      hang();
      await lost;
    }
  };
  const runId = await startTailoring(applicationId);
  await hung;
  // the job goes back to the queue, and what the worker held in memory is never saved
  await app.get<PgBoss>(BOSS).stop({ graceful: false });
  const dead = app;

  // the next worker finds the local model down
  before = ({ locality }) => {
    if (locality === 'local') {
      throw new APICallError({
        message: 'down',
        url: 'http://localhost:11434',
        requestBodyValues: {},
        statusCode: 503,
      });
    }
  };
  app = await startApp();
  const parked = await reaches(runId, 'awaiting_user');
  const reason = parked.awaiting!;
  if (reason.kind !== 'external_fallback_approval') {
    throw new Error(reason.kind);
  }
  expect(promptsFor('tailor_entry')).toEqual([]);
  expect(reason.preview.prompt).toContain(WORK.tool);
  expect(reason.preview.prompt).not.toMatch(CONTACT_TRACE);
  await post(`runs/${runId}/resume`, {
    approveExternalRevisionId: reason.toModelConfigRevisionId,
  }).expect(204);
  await reaches(runId);
  expect(promptsFor('tailor_entry')).toHaveLength(1);

  // every call of the run: which entry, which model and how it ended
  const written = async () =>
    (
      await pg.pool.query<{ step: number; model: string; outcome: string }>(
        `SELECT s.idx AS step, c.model_config_revision_id AS model, c.outcome
         FROM ai_call c JOIN job_step s ON s.id = c.job_step_id
         WHERE s.workflow_run_id = $1 ORDER BY s.idx, c.started_at`,
        [runId],
      )
    ).rows.map(({ step, model, outcome }) => [
      step,
      model === local.revision.id ? 'local' : 'external',
      outcome,
    ]);
  const rows = await written();
  expect(rows).toEqual([
    // the finished entry was not asked about again
    [0, 'local', 'succeeded'],
    // the call that was lost with the worker counts as possibly billed
    [1, 'local', 'possibly_billed'],
    // the local model is down: once before the user is asked, and once before the approved model is
    [1, 'local', 'failed'],
    [1, 'local', 'failed'],
    [1, 'external', 'succeeded'],
  ]);

  // one draft, and the dead worker changes nothing when its model does answer at last: neither the record
  // of the calls nor what the steps saved
  const steps = async () =>
    (
      await pg.pool.query(
        `SELECT idx, status, attempt, output, finished_at FROM job_step
         WHERE workflow_run_id = $1 ORDER BY idx`,
        [runId],
      )
    ).rows;
  const saved = await steps();
  release();
  await dead.close();
  expect(await written()).toEqual(rows);
  expect(await steps()).toEqual(saved);
  const drafts = await pg.pool.query('SELECT id FROM document_draft WHERE application_id = $1', [
    applicationId,
  ]);
  expect(drafts.rows).toHaveLength(1);

  const draft = await checked(applicationId);
  const made = await approveEach(draft);
  expect(await textOfPdf(made.versionId)).not.toContain(PLANTED);
}, 90_000);
