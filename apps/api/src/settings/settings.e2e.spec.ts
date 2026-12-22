import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { MockLanguageModelV4 } from 'ai/test';
import { createLocalJWKSet } from 'jose';
import { Pool } from 'pg';
import request from 'supertest';
import { APP_ORIGIN, createTestApp, makeKey, mintToken, testEnv } from '../../test/support/app.js';
import { textReply } from '../../test/support/llm.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb, type Db } from '../db/client.js';
import { currentPeriod } from '../llm/budget.js';
import { ModelBusyError } from '../llm/errors.js';
import { LlmService } from '../llm/llm.module.js';
import { createLanguageModel } from '../llm/providers.js';
import { runTask, type RunTaskOptions } from '../llm/run-task.js';
import { describeTestFailure } from './settings.service.js';

const XSRF = 'A'.repeat(43);
// the provider whose models answer from a mock instead of the network
const MOCK_PROVIDER = 'mock-provider';

let testDb: TestDb;
let admin: Pool;
let appDb: ReturnType<typeof createDb>;
let app: INestApplication;
let srv: ReturnType<INestApplication['getHttpServer']>;
let token: string;
let mockModel: MockLanguageModelV4;
// what the service last passed to the model layer
let lastRunOptions: RunTaskOptions | undefined;
let n = 0;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  admin = new Pool({ connectionString: testDb.urls.superuser });
  appDb = createDb(testDb.urls.rt_app);
  const key = await makeKey('kid-1');
  token = await mintToken(key);
  mockModel = new MockLanguageModelV4({
    doGenerate: textReply('{"ok":true,"echo":"ping"}'),
  });
  const env = testEnv({ DATABASE_URL: testDb.urls.rt_app });
  app = await createTestApp(env, createLocalJWKSet({ keys: [key.publicJwk] }), {
    database: true,
    configure: (builder) =>
      builder.overrideProvider(LlmService).useValue({
        run: (task: never, input: never, opts: never) => {
          lastRunOptions = opts;
          return runTask(
            {
              db: appDb.db as Db,
              env,
              createModel: (provider, rev, e) =>
                provider.name.startsWith(MOCK_PROVIDER)
                  ? mockModel
                  : createLanguageModel(provider, rev, e),
            },
            task,
            input,
            opts,
          );
        },
      }),
  });
  srv = app.getHttpServer();
}, 240_000);

afterAll(async () => {
  await app?.close();
  await appDb?.pool.end();
  await admin?.end();
  await testDb?.stop();
});

const auth = (req: request.Test) =>
  req
    .set('cf-access-jwt-assertion', token)
    .set('Origin', APP_ORIGIN)
    .set('Cookie', `XSRF-TOKEN=${XSRF}`)
    .set('X-XSRF-TOKEN', XSRF);

const get = (path: string) => auth(request(srv).get(path));
const post = (path: string, body: unknown) => auth(request(srv).post(path)).send(body as object);
const put = (path: string, body: unknown) => auth(request(srv).put(path)).send(body as object);
const patch = (path: string) => auth(request(srv).patch(path));

const revision = (overrides: Record<string, unknown> = {}) => ({
  modelId: 'llama3',
  structuredOutputMode: 'prompted',
  supportsSystemPrompt: true,
  contextTokens: 8000,
  maxOutputTokens: 2000,
  timeoutMs: 5000,
  maxConcurrency: 1,
  inputPriceMicrosPerMtok: 0,
  outputPriceMicrosPerMtok: 0,
  maxCostPerCallMicros: 0,
  monthlyBudgetMicros: null,
  malformedRetries: 0,
  settings: {},
  ...overrides,
});

async function makeProvider(overrides: Record<string, unknown> = {}) {
  n += 1;
  const res = await post('/api/settings/providers', {
    name: `provider-${n}`,
    kind: 'ollama',
    baseUrl: 'http://127.0.0.1:1',
    locality: 'local',
    ...overrides,
  }).expect(201);
  return res.body as { id: string; name: string };
}

// A provider whose models answer from the mock model
const makeMockProvider = () => makeProvider({ name: `${MOCK_PROVIDER}-${(n += 1)}` });

async function makeModel(
  providerId: string,
  rev: Record<string, unknown> = {},
  label = `model-${(n += 1)}`,
) {
  const res = await post('/api/settings/models', {
    providerId,
    label,
    revision: revision(rev),
  }).expect(201);
  return res.body as {
    id: string;
    label: string;
    currentRevision: { id: string; monthlyBudgetMicros: number | null };
  };
}

describe('the app with the job runtime and the model layer', () => {
  it('boots against a real database, records the prompts and answers /api/health/live', async () => {
    await request(srv).get('/api/health/live').expect(200, { status: 'ok' });
    const { rows } = await admin.query('SELECT task_name FROM prompt_version');
    expect(rows).toContainEqual({ task_name: 'connection_test' });
  });
});

describe('access', () => {
  it('needs an Access token', async () => {
    await request(srv).get('/api/settings/providers').expect(403);
  });
});

describe('providers', () => {
  it('POST provider with local locality and public base URL -> 400', async () => {
    const res = await post('/api/settings/providers', {
      name: 'public-local',
      kind: 'ollama',
      baseUrl: 'http://93.184.216.34:11434',
      locality: 'local',
    }).expect(400);
    expect(JSON.stringify(res.body)).toContain('public address');
  });

  it('a local ollama provider needs no base URL; another local kind does', async () => {
    const body = { name: 'ollama-default', kind: 'ollama', baseUrl: null, locality: 'local' };
    await post('/api/settings/providers', body).expect(201);
    const res = await post('/api/settings/providers', {
      ...body,
      name: 'openai-default',
      kind: 'openai',
    }).expect(400);
    expect(JSON.stringify(res.body)).toContain('base URL');
  });

  it('provider responses never include key values; apiKeyPresent reflects env', async () => {
    process.env['RT_PROVIDER_KEY_PRESENT_ONE'] = 'sk-secret-value-123';
    try {
      const present = await makeProvider({ apiKeyEnv: 'RT_PROVIDER_KEY_PRESENT_ONE' });
      const absent = await makeProvider({ apiKeyEnv: 'RT_PROVIDER_KEY_NOT_SET_ONE' });
      const list = await get('/api/settings/providers').expect(200);
      const byId = new Map((list.body as { id: string }[]).map((p) => [p.id, p]));
      expect(byId.get(present.id)).toMatchObject({
        apiKeyEnv: 'RT_PROVIDER_KEY_PRESENT_ONE',
        apiKeyPresent: true,
      });
      expect(byId.get(absent.id)).toMatchObject({ apiKeyPresent: false });
      expect(JSON.stringify(list.body)).not.toContain('sk-secret-value-123');
      expect(JSON.stringify(present)).not.toContain('sk-secret-value-123');
    } finally {
      delete process.env['RT_PROVIDER_KEY_PRESENT_ONE'];
    }
  });

  it('refuses a request that carries a key value', async () => {
    await post('/api/settings/providers', {
      name: 'with-key',
      kind: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      locality: 'local',
      apiKey: 'sk-1',
    }).expect(400);
  });

  it('refuses an api_key_env that is not an allowed key variable', async () => {
    await post('/api/settings/providers', {
      name: 'bad-env',
      kind: 'openai',
      locality: 'external',
      apiKeyEnv: 'DATABASE_URL',
    }).expect(400);
  });

  it('accepts a provider key variable of the app and a custom RT_PROVIDER_KEY_ one', async () => {
    await post('/api/settings/providers', {
      name: 'anthropic-main',
      kind: 'anthropic',
      locality: 'external',
      apiKeyEnv: 'ANTHROPIC_API_KEY',
    }).expect(201);
    await post('/api/settings/providers', {
      name: 'vllm-box',
      kind: 'openai_compatible',
      baseUrl: 'http://127.0.0.1:8000/v1',
      locality: 'local',
      apiKeyEnv: 'RT_PROVIDER_KEY_VLLM_BOX',
    }).expect(201);
  });

  it('a duplicate provider name -> 409', async () => {
    const body = { name: 'dup', kind: 'ollama', baseUrl: 'http://127.0.0.1:1', locality: 'local' };
    await post('/api/settings/providers', body).expect(201);
    await post('/api/settings/providers', body).expect(409);
  });
});

describe('models', () => {
  it('POST model creates a model_config plus its first revision as the current one', async () => {
    const provider = await makeProvider();
    const model = await makeModel(provider.id);
    const { rows } = await admin.query(
      'SELECT current_revision_id FROM model_config WHERE id = $1',
      [model.id],
    );
    expect(rows[0].current_revision_id).toBe(model.currentRevision.id);
    const list = await get('/api/settings/models').expect(200);
    expect(
      (list.body as { id: string; providerName: string }[]).find((m) => m.id === model.id),
    ).toMatchObject({ providerName: provider.name, label: model.label, status: 'active' });
  });

  it('model revision POST creates a new row and old revision is unchanged', async () => {
    const provider = await makeProvider();
    const model = await makeModel(provider.id);
    const before = (
      await admin.query('SELECT * FROM model_config_revision WHERE id = $1', [
        model.currentRevision.id,
      ])
    ).rows[0];

    const res = await post(
      `/api/settings/models/${model.id}/revisions`,
      revision({ modelId: 'llama4' }),
    ).expect(201);

    expect(res.body.currentRevision.id).not.toBe(model.currentRevision.id);
    expect(res.body.currentRevision.modelId).toBe('llama4');
    const { rows } = await admin.query(
      'SELECT id FROM model_config_revision WHERE model_config_id = $1',
      [model.id],
    );
    expect(rows).toHaveLength(2);
    const after = (
      await admin.query('SELECT * FROM model_config_revision WHERE id = $1', [
        model.currentRevision.id,
      ])
    ).rows[0];
    expect(after).toEqual(before);
    const current = await admin.query(
      'SELECT current_revision_id FROM model_config WHERE id = $1',
      [model.id],
    );
    expect(current.rows[0].current_revision_id).toBe(res.body.currentRevision.id);
  });

  it('a monthly budget lowered or raised mid-month applies from the next call on', async () => {
    const provider = await makeMockProvider();
    // a call may write 2000 tokens at 1 USD per million: 2000 micros
    const priced = { outputPriceMicrosPerMtok: 1_000_000, maxCostPerCallMicros: 5000 };
    const model = await makeModel(provider.id, { ...priced, monthlyBudgetMicros: 3000 });
    const test = () => post(`/api/settings/models/${model.id}/test`, {}).expect(200);
    // the first call creates the month's budget row and spends 200 of it, so a second one fits too
    expect((await test()).body).toMatchObject({ ok: true });
    await post(
      `/api/settings/models/${model.id}/revisions`,
      revision({ ...priced, monthlyBudgetMicros: 1000 }),
    ).expect(201);
    expect((await test()).body).toMatchObject({ ok: false, reason: 'other' });

    await post(
      `/api/settings/models/${model.id}/revisions`,
      revision({ ...priced, monthlyBudgetMicros: 50_000 }),
    ).expect(201);
    expect((await test()).body).toMatchObject({ ok: true });
  });

  it('a revision for an unknown model -> 404, and an invalid body -> 400', async () => {
    await post(`/api/settings/models/${randomUUID()}/revisions`, revision()).expect(404);
    const provider = await makeProvider();
    await post('/api/settings/models', {
      providerId: provider.id,
      label: 'bad',
      revision: revision({ contextTokens: -1 }),
    }).expect(400);
    await post('/api/settings/models', {
      providerId: provider.id,
      label: 'bad',
      revision: revision({ maxOutputTokens: 9000 }),
    }).expect(400);
  });

  it('PATCH retire marks the model retired', async () => {
    const provider = await makeProvider();
    const model = await makeModel(provider.id);
    const res = await patch(`/api/settings/models/${model.id}/retire`).expect(200);
    expect(res.body).toMatchObject({ id: model.id, status: 'retired' });
    await patch(`/api/settings/models/${randomUUID()}/retire`).expect(404);
  });
});

describe('tasks', () => {
  it('an unassigned task reads as null', async () => {
    await get('/api/settings/tasks/connection_test').expect(200, {
      taskName: 'connection_test',
      modelConfigId: null,
      fallbackModelConfigIds: [],
    });
  });

  it('PUT sets the primary and the fallbacks, GET returns them', async () => {
    const provider = await makeProvider();
    const primary = await makeModel(provider.id);
    const fallback = await makeModel(provider.id);

    await put('/api/settings/tasks/connection_test', {
      modelConfigId: primary.id,
      fallbackModelConfigIds: [fallback.id],
    }).expect(200);

    await get('/api/settings/tasks/connection_test').expect(200, {
      taskName: 'connection_test',
      modelConfigId: primary.id,
      fallbackModelConfigIds: [fallback.id],
    });
    const list = await get('/api/settings/tasks').expect(200);
    expect(list.body).toContainEqual({
      taskName: 'connection_test',
      modelConfigId: primary.id,
      fallbackModelConfigIds: [fallback.id],
    });
  });

  it('an unknown task is a 404; an unknown, retired or repeated model is a 400', async () => {
    const provider = await makeProvider();
    const model = await makeModel(provider.id);
    await put('/api/settings/tasks/no_such_task', { modelConfigId: model.id }).expect(404);
    await put('/api/settings/tasks/connection_test', { modelConfigId: randomUUID() }).expect(400);
    await put('/api/settings/tasks/connection_test', {
      modelConfigId: model.id,
      fallbackModelConfigIds: [model.id],
    }).expect(400);
    await patch(`/api/settings/models/${model.id}/retire`).expect(200);
    await put('/api/settings/tasks/connection_test', { modelConfigId: model.id }).expect(400);
    // nor as a fallback, which would be skipped without a word
    const active = await makeModel(provider.id);
    const res = await put('/api/settings/tasks/connection_test', {
      modelConfigId: active.id,
      fallbackModelConfigIds: [model.id],
    }).expect(400);
    expect(JSON.stringify(res.body)).toContain(model.label);
  });

  it('takes ids in upper case', async () => {
    const provider = await makeProvider();
    const primary = await makeModel(provider.id.toUpperCase());
    const fallback = await makeModel(provider.id);

    const res = await put('/api/settings/tasks/connection_test', {
      modelConfigId: primary.id.toUpperCase(),
      fallbackModelConfigIds: [fallback.id.toUpperCase()],
    }).expect(200);

    expect(res.body).toMatchObject({
      modelConfigId: primary.id,
      fallbackModelConfigIds: [fallback.id],
    });
    await put('/api/settings/tasks/connection_test', {
      modelConfigId: primary.id,
      fallbackModelConfigIds: [primary.id.toUpperCase()],
    }).expect(400);
  });
});

describe('test connection', () => {
  it('test connection against an unreachable local base URL -> 200 {ok:false, reason:"unreachable"}', async () => {
    // Review Focus 1: nothing listens on 127.0.0.1:1
    const provider = await makeProvider({ kind: 'ollama', baseUrl: 'http://127.0.0.1:1' });
    const model = await makeModel(provider.id);

    const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);

    expect(res.body).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(res.body.message).toContain('http://127.0.0.1:1');
  });

  it('a refused connection (a closed port) is unreachable too', async () => {
    const closed = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    const provider = await makeProvider({ baseUrl: `http://127.0.0.1:${closed}` });
    const model = await makeModel(provider.id);

    const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);

    expect(res.body).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(res.body.message).toContain(`127.0.0.1:${closed}`);
  });

  it('test connection with mock success -> {ok:true}', async () => {
    const provider = await makeMockProvider();
    const model = await makeModel(provider.id);
    mockModel.doGenerateCalls.length = 0;

    const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);

    expect(res.body).toMatchObject({ ok: true });
    expect(res.body.latencyMs).toBeGreaterThanOrEqual(0);
    expect(mockModel.doGenerateCalls).toHaveLength(1);
    // it answers before a proxy gives up on the request, however busy the model is
    expect(lastRunOptions?.maxWaitMs).toBeLessThanOrEqual(30_000);
    // a second test runs the model again: the cache is bypassed
    await post(`/api/settings/models/${model.id}/test`, {}).expect(200);
    expect(mockModel.doGenerateCalls).toHaveLength(2);
  });

  it('reports the time of the call itself, not the wait for its turn', async () => {
    const provider = await makeMockProvider();
    const model = await makeModel(provider.id, { maxConcurrency: 1 });
    const reply = mockModel.doGenerate;
    // the first call holds the model for two seconds; the second waits for it and is answered at once
    let calls = 0;
    mockModel.doGenerate = async (options) => {
      calls += 1;
      if (calls === 1) {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      return reply(options);
    };
    const run = async () =>
      (await post(`/api/settings/models/${model.id}/test`, {}).expect(200)).body as {
        latencyMs: number;
      };
    try {
      const first = run();
      await vi.waitFor(() => expect(calls).toBe(1));
      const second = run();
      expect((await first).latencyMs).toBeGreaterThanOrEqual(1_990);
      expect((await second).latencyMs).toBeLessThan(1_500);
    } finally {
      mockModel.doGenerate = reply;
    }
  });

  it('says what went wrong when every address of the host refused the connection', () => {
    const refused = ['::1', '127.0.0.1'].map((host) =>
      Object.assign(new Error(`connect ECONNREFUSED ${host}:11434`), { code: 'ECONNREFUSED' }),
    );
    const error = new TypeError('fetch failed', {
      cause: Object.assign(new AggregateError(refused, ''), { code: 'ECONNREFUSED' }),
    });

    const result = describeTestFailure(error, 'm', 'http://localhost:11434');

    expect(result.reason).toBe('unreachable');
    expect(result.message).toContain('ECONNREFUSED ::1:11434');
    expect(result.message).toContain('ECONNREFUSED 127.0.0.1:11434');
  });

  it('says that the model is busy when its turn does not come', () => {
    expect(describeTestFailure(new ModelBusyError(), 'm', null)).toMatchObject({
      reason: 'other',
      message: expect.stringContaining('busy'),
    });
  });

  it('tests the given model, not the one the task is assigned to', async () => {
    const provider = await makeMockProvider();
    const assigned = await makeModel(provider.id);
    await put('/api/settings/tasks/connection_test', { modelConfigId: assigned.id }).expect(200);
    const unreachable = await makeProvider({ baseUrl: 'http://127.0.0.1:1' });
    const model = await makeModel(unreachable.id);

    const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);

    expect(res.body).toMatchObject({ ok: false, reason: 'unreachable' });
  });

  it('a missing key variable -> {ok:false, reason:"auth"} that names the variable, and no call is made', async () => {
    const provider = await makeProvider({
      name: `keyed-provider-${(n += 1)}`,
      kind: 'openai_compatible',
      baseUrl: 'http://127.0.0.1:8000/v1',
      apiKeyEnv: 'RT_PROVIDER_KEY_NEVER_SET',
    });
    const model = await makeModel(provider.id);

    const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);

    expect(res.body).toMatchObject({ ok: false, reason: 'auth' });
    expect(res.body.message).toContain('RT_PROVIDER_KEY_NEVER_SET');
  });

  it('a rejected key (401) -> reason auth', async () => {
    const provider = await makeMockProvider();
    const model = await makeModel(provider.id);
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        const { APICallError } = await import('ai');
        throw new APICallError({
          message: 'bad key',
          url: 'http://x',
          requestBodyValues: {},
          statusCode: 401,
        });
      },
    });
    const original = mockModel;
    mockModel = failing;
    try {
      const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);
      expect(res.body).toMatchObject({ ok: false, reason: 'auth' });
    } finally {
      mockModel = original;
    }
  });

  it('a model that keeps returning invalid output -> reason malformed', async () => {
    const provider = await makeMockProvider();
    const model = await makeModel(provider.id);
    const original = mockModel;
    mockModel = new MockLanguageModelV4({ doGenerate: textReply('{"nope":1}') });
    try {
      const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);
      expect(res.body).toMatchObject({ ok: false, reason: 'malformed' });
    } finally {
      mockModel = original;
    }
  });

  it('a call that outlives the timeout -> reason timeout', async () => {
    const provider = await makeMockProvider();
    const model = await makeModel(provider.id, { timeoutMs: 1000 });
    const original = mockModel;
    mockModel = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }: { abortSignal?: AbortSignal }) =>
        new Promise((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason));
        }),
    });
    try {
      const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);
      expect(res.body).toMatchObject({ ok: false, reason: 'timeout' });
    } finally {
      mockModel = original;
    }
  });

  it('a priced model without a monthly budget -> the budget_missing message', async () => {
    const provider = await makeMockProvider();
    const model = await makeModel(
      provider.id,
      {
        inputPriceMicrosPerMtok: 3_000_000,
        outputPriceMicrosPerMtok: 15_000_000,
        maxCostPerCallMicros: 1_000_000,
        monthlyBudgetMicros: null,
      },
      'Sonnet test',
    );

    const res = await post(`/api/settings/models/${model.id}/test`, {}).expect(200);

    expect(res.body).toEqual({
      ok: false,
      reason: 'other',
      message: 'Set a monthly budget for Sonnet test (or set its prices to 0)',
    });
  });

  it('an unknown model -> 404', async () => {
    await post(`/api/settings/models/${randomUUID()}/test`, {}).expect(404);
  });
});

describe('budgets', () => {
  it('returns the current period per model with the possibly_billed count', async () => {
    const provider = await makeProvider();
    const model = await makeModel(provider.id, { monthlyBudgetMicros: 20_000_000 });
    const period = currentPeriod(new Date());
    await admin.query(
      `INSERT INTO model_budget (model_config_id, period, limit_micros, spent_micros, reserved_micros)
       VALUES ($1, $2, 20000000, 3000000, 1000000)`,
      [model.id, period],
    );
    await admin.query(
      `INSERT INTO ai_call (task_name, model_config_revision_id, attempt, outcome)
       VALUES ('connection_test', $1, 1, 'possibly_billed'), ('connection_test', $1, 1, 'succeeded')`,
      [model.currentRevision.id],
    );

    const res = await get('/api/settings/budgets').expect(200);

    expect(
      (res.body as { modelConfigId: string }[]).find((b) => b.modelConfigId === model.id),
    ).toEqual({
      modelConfigId: model.id,
      label: model.label,
      period,
      limitMicros: 20_000_000,
      spentMicros: 3_000_000,
      reservedMicros: 1_000_000,
      possiblyBilledCalls: 1,
    });
  });

  it('a revision without a budget reports no limit, even when a model_budget row still has one', async () => {
    const provider = await makeProvider();
    const model = await makeModel(provider.id, { monthlyBudgetMicros: 20_000_000 });
    await admin.query(
      `INSERT INTO model_budget (model_config_id, period, limit_micros, spent_micros, reserved_micros)
       VALUES ($1, $2, 20000000, 3000000, 0)`,
      [model.id, currentPeriod(new Date())],
    );
    await post(
      `/api/settings/models/${model.id}/revisions`,
      revision({ monthlyBudgetMicros: null }),
    ).expect(201);
    await admin.query(
      `INSERT INTO ai_call (task_name, model_config_revision_id, attempt, outcome)
       SELECT 'connection_test', current_revision_id, 1, 'possibly_billed'
       FROM model_config WHERE id = $1`,
      [model.id],
    );

    const res = await get('/api/settings/budgets').expect(200);

    expect(
      (res.body as { modelConfigId: string }[]).find((b) => b.modelConfigId === model.id),
    ).toMatchObject({ limitMicros: null, spentMicros: 3_000_000 });
  });

  it('a model whose budget was removed still shows what it spent or reserved this month', async () => {
    const provider = await makeProvider();
    const spent = await makeModel(provider.id);
    const reserved = await makeModel(provider.id);
    const idle = await makeModel(provider.id);
    await admin.query(
      `INSERT INTO model_budget (model_config_id, period, limit_micros, spent_micros, reserved_micros)
       VALUES ($1, $4, 9, 5, 0), ($2, $4, 9, 0, 6), ($3, $4, 9, 0, 0)`,
      [spent.id, reserved.id, idle.id, currentPeriod(new Date())],
    );

    const { body } = await get('/api/settings/budgets').expect(200);

    const of = (id: string) =>
      (body as { modelConfigId: string }[]).find((b) => b.modelConfigId === id);
    expect(of(spent.id)).toMatchObject({ limitMicros: null, spentMicros: 5, reservedMicros: 0 });
    expect(of(reserved.id)).toMatchObject({ limitMicros: null, spentMicros: 0, reservedMicros: 6 });
    expect(of(idle.id)).toBeUndefined();
  });

  it('a model with a budget but no row yet shows its limit and zero spending', async () => {
    const provider = await makeProvider();
    const model = await makeModel(provider.id, { monthlyBudgetMicros: 7_000_000 });

    const res = await get('/api/settings/budgets').expect(200);

    expect(
      (res.body as { modelConfigId: string }[]).find((b) => b.modelConfigId === model.id),
    ).toMatchObject({ limitMicros: 7_000_000, spentMicros: 0, reservedMicros: 0 });
  });
});

describe('backups status', () => {
  it('is empty before any run, then reports the last run of each kind', async () => {
    await get('/api/backups/status').expect(200, { backup: null, verify: null, drill: null });

    await admin.query(
      `INSERT INTO backup_run (kind, status, stage, finished_at, details) VALUES
       ('backup', 'failed', 'offsite', '2026-12-01T01:00:00Z', '{}'),
       ('backup', 'succeeded', NULL, '2026-12-02T01:00:00Z', '{}'),
       ('verify', 'succeeded', NULL, '2026-12-03T02:00:00Z', '{}')`,
    );

    const res = await get('/api/backups/status').expect(200);
    expect(res.body).toEqual({
      backup: { at: '2026-12-02T01:00:00.000Z', status: 'succeeded', stage: null },
      verify: { at: '2026-12-03T02:00:00.000Z', status: 'succeeded', stage: null },
      drill: null,
    });
  });
});
