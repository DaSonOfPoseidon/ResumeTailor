# ResumeTailor Phase 1 (Foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the deployable base of ResumeTailor. When this phase is done, the following work end to end
behind Cloudflare Access:

- the database, with four roles and immutability enforced by the database;
- durable jobs;
- a provider-neutral AI layer with budgets, caching, redaction and the local→external rule;
- encrypted backups, copied off-site and restore-checked every week.

All of this is in place before any real resume data goes in.

**Architecture:** An npm workspaces monorepo:

- `packages/shared` holds the Zod schemas.
- `apps/api` is NestJS. It serves `/api`, serves the Angular build, and runs the pg-boss worker in the same
  process.
- `apps/web` is Angular.

Postgres 16 is accessed through Drizzle. pg-boss runs the jobs, and our own `workflow_run`/`job_step` tables
hold the checkpoints. The Vercel AI SDK sits behind a single `runTask` entry point. The backups are host bash
scripts plus a small Node helper, run by systemd timers.

**Tech Stack:**

- TypeScript (strict) on Node 22, NestJS (Express), Angular (standalone components and signals), Drizzle ORM
  with drizzle-kit, Zod.
- pg-boss, the Vercel AI SDK (`ai` and its provider packages), `jose`, `ipaddr.js`, `libphonenumber-js`,
  `safe-stable-stringify`.
- Tests: Vitest and `@testcontainers/postgresql`.
- Host tools: `age` and `rclone`, plus Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-17-resume-tailor-design.md`. Every section reference below (§N)
points into it.

## Global Constraints

- Node 22 (the host has v22.22.0). TypeScript `strict: true` everywhere. No Python in this repo.
- Production compose has exactly two services: `web` and `postgres` (`postgres:16-alpine`). No Redis,
  vector DB, microservices or extra containers.
- Every compose service has `restart: unless-stopped`.
- `web` has `mem_limit: 1536m` and `memswap_limit: 1536m`. Postgres keeps the server default (1g).
- Host port **3020** maps to the container's 3000. It was checked free on 2026-12-17; check again with
  `docker ps --format '{{.Ports}}'` before the first `up`.
- Labels on `web`:
  - `monitoring.http.path: "/api/health"`
  - `wud.watch: "false"`
  - `cloudflare-tunnel.enable: "true"`, `cloudflare-tunnel.subdomain: "resumetailor"`,
    `cloudflare-tunnel.port: "3000"`, `cloudflare-tunnel.access: "true"`
- Label on `postgres`: `wud.tag.include: '^\d+-alpine$$'`.
- Healthcheck: Node `fetch` against `http://localhost:3000/api/health/live`. Never use `curl`.
- Secrets:
  - They live only in a gitignored `.env`. `.env.example` holds names, never values.
  - The app refuses to start when a password is shorter than 24 characters or matches a known default
    (`change-me`, `changeme`, `password`, `postgres`, `secret`, `example`, case-insensitive substring).
  - A literal `$` in compose must be written `$$`.
- Database roles: `rt_migrate`, `rt_app`, `rt_backup`, `rt_verify`.
  - The `web` service's environment gets **only** `rt_app`'s URL.
  - `rt_migrate`'s URL is passed only to the one-off migrate command.
- Only files under `apps/api/src/llm/` may import `ai`'s provider packages (`@ai-sdk/*`,
  `@openrouter/ai-sdk-provider`, `ollama-ai-provider-v2`). An ESLint `no-restricted-imports` rule enforces
  this.
- Every model call goes through `runTask`. Models get **no tools**, and every output is Zod-validated.
- Money is stored as integer **USD micros** (`bigint`; 1 USD = 1_000_000). Floats are never used for money.
- Checks command (every task ends green): `npm run lint && npm run format:check && npm test`.
- Look up any library API on Context7 before using it. Prefer a library to custom infrastructure.
- **No git commits or pushes unless the user asks in that moment.** The "Checkpoint" steps below list what
  to stage; run them only with permission. Before any commit to a GitHub repo, check
  `gh variable get CLAUDE_AUTONOMOUS`.

## Review Focus

1. **A local model unreachable from the container** (Ollama runs on the host at :11434, so the container
   reaches it through `host.docker.internal`). Expected: "Test connection" returns
   `{ ok: false, reason: 'unreachable' }` with a readable message, not a 500. The test is in Task 10.
2. **A budget reservation that crosses a month boundary.** A call reserved on Dec 31 and settled on Jan 1 must
   settle against the period row it reserved on. Expected: December's `reserved` returns to 0, and January's
   is untouched. The test is in Task 7.
3. **Cloudflare rotating its Access signing key.** A token signed by a new `kid` must verify once the JWKS
   is fetched again, without a restart. The test is in Task 3.
4. **The off-site remote being down during a nightly backup.** Expected: the encrypted local copy is still
   written, `backup_run` records `failed` with stage `offsite`, and `/api/health` returns 503. No silent
   success. The test is in Task 12.
5. **A model in `prompted` mode wrapping its JSON in Markdown fences, or adding unknown keys.** Expected: the
   fences are stripped, unknown keys are dropped by Zod's default strip, the result validates and it counts
   as a first-try success. The test is in Task 6.

---

## File structure

```
ResumeTailor/
  package.json                      # workspaces + root scripts (lint, format:check, test, test:backup)
  tsconfig.base.json  eslint.config.mjs  .prettierrc  .gitignore  .env.example
  docker-compose.yml  Dockerfile
  packages/shared/src/
    index.ts
    env.ts                          # EnvSchema (Zod) + forbidden-default check
    llm.ts                          # StructuredOutputMode, Locality, GenerationSettings, AwaitingUserReason
    backup.ts                       # BackupManifest, BackupRunDetails
    settings.ts                     # API request/response schemas for providers/models/tasks/budgets
  apps/api/
    drizzle.config.ts
    drizzle/                        # generated SQL migrations (drizzle-kit)
    src/
      main.ts  app.module.ts
      config/env.ts                 # loadEnv(process.env) -> Env
      db/
        client.ts                   # createDb(url) -> Db
        zjsonb.ts                   # zjsonb(schema) customType
        schema/{models,llm,workflow,backup}.ts   # Drizzle tables (Phase 1 subset)
        immutability.ts             # IMMUTABLE_TABLES + applyRolesAndImmutability(sql)
        migrate.ts                  # db:migrate entry: drizzle migrate -> pg-boss migrate -> grants
        validate.ts                 # db:validate entry (also used by verify-restore)
      security/
        access.guard.ts  public.decorator.ts  csrf.middleware.ts
      jobs/
        boss.ts                     # createBoss(), QUEUES, queue options
        workflow.service.ts         # startRun, advance, cancelRun, resumeRun
        step-registry.ts            # registerWorkflow(kind, steps)
      llm/
        providers.ts                # createLanguageModel(provider, revision)
        locality.ts                 # assertLocality(provider)
        tasks.ts                    # defineTask, TaskRegistry, prompt_version sync
        run-task.ts                 # runTask(...)
        output.ts                   # parsePromptedJson
        errors.ts                   # classifyError, AwaitingUserError, PermanentTaskError
        cache.ts                    # cacheKey, getCached, putCached
        budget.ts                   # estimateTokens, estimateCostMicros, reserve, settle, release
        redact.ts                   # redactContacts, restoreContacts
        tasks/connection-test.ts
      settings/settings.controller.ts  settings.service.ts
      health/health.controller.ts
    test/support/pg.ts              # startTestDb() via Testcontainers
  apps/web/src/app/
    app.routes.ts  app.config.ts
    settings/  backups/             # minimal pages
  ops/
    db/init-roles.sh                # mounted into postgres /docker-entrypoint-initdb.d
    backup/
      backup.sh  verify-restore.sh  record-drill.sh  prune.mjs  lib.sh
      install.sh  RESTORE.md
      systemd/resumetailor-backup.{service,timer}  resumetailor-verify.{service,timer}
      test/run.sh                   # end-to-end backup test (npm run test:backup)
```

---

### Task 1: Monorepo scaffold, checks and the liveness endpoint

**Files:**

- Create: root `package.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `.gitignore`,
  `.env.example`, `packages/shared/{package.json,tsconfig.json,src/index.ts,src/env.ts}`
- Create: `apps/api/{package.json,tsconfig.json,vitest.config.ts,src/main.ts,src/app.module.ts,src/config/env.ts,src/health/health.controller.ts}`
- Create: `apps/web/`, generated with
  `npx @angular/cli@latest new web --directory apps/web --standalone --routing --style=scss --ssr=false --skip-git --skip-install`
- Test: `apps/api/src/health/health.e2e.spec.ts`, `packages/shared/src/env.spec.ts`

**Interfaces:**

- Produces:
  - `EnvSchema` and `type Env` (from `@resumetailor/shared`).
  - `loadEnv(source: NodeJS.ProcessEnv): Env`. It throws `Error` naming each invalid key.
  - Env keys:
    - `NODE_ENV`
    - `PORT` (default 3000)
    - `DATABASE_URL` (rt_app)
    - `APP_ORIGIN` (e.g. `https://resumetailor.<domain>`)
    - `CF_ACCESS_TEAM_DOMAIN`
    - `CF_ACCESS_AUD`
    - `ALLOWED_EMAILS` (comma list → `string[]`)
    - `DEV_ACCESS_EMAIL?`
    - provider key vars (optional strings): `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
      `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENROUTER_API_KEY`
  - `GET /api/health/live` → `200 {"status":"ok"}`.
  - Root scripts:
    - `lint`, `format:check`, `test` (runs every workspace's `test`)
    - `build` (shared → web → api)
    - `db:migrate` and `db:validate` (forwarded to api)

- [ ] **Step 1:** Run `git init` in `/srv/CodeServer/ResumeTailor`. This creates the repo only; don't commit.
      Write a `.gitignore` covering `node_modules`, `dist`, `.env`, `*.age`, `coverage`, `.angular`.
- [ ] **Step 2: Write the failing tests**

```ts
// packages/shared/src/env.spec.ts
it('rejects a default-looking password inside DATABASE_URL', () => {
  expect(() =>
    loadEnv({ ...validEnv, DATABASE_URL: 'postgres://rt_app:change-me-in-production-xx@db/rt' }),
  ).toThrow(/DATABASE_URL/);
});
it('rejects a password shorter than 24 chars', () => {
  expect(() => loadEnv({ ...validEnv, DATABASE_URL: 'postgres://rt_app:short@db/rt' })).toThrow(
    /24/,
  );
});
it('refuses DEV_ACCESS_EMAIL in production', () => {
  expect(() => loadEnv({ ...validEnv, NODE_ENV: 'production', DEV_ACCESS_EMAIL: 'a@b.c' })).toThrow(
    /DEV_ACCESS_EMAIL/,
  );
});
it('splits ALLOWED_EMAILS and lowercases them', () => {
  expect(loadEnv({ ...validEnv, ALLOWED_EMAILS: 'A@x.com, b@y.com' }).ALLOWED_EMAILS).toEqual([
    'a@x.com',
    'b@y.com',
  ]);
});
// apps/api/src/health/health.e2e.spec.ts (supertest against the Nest app)
it('GET /api/health/live returns 200 {status:"ok"}', async () => {
  await request(app.getHttpServer()).get('/api/health/live').expect(200, { status: 'ok' });
});
```

- [ ] **Step 3:** Run `npm test`. Expected: FAIL, because `loadEnv` isn't defined yet.
- [ ] **Step 4: Implement the pieces**
  - `EnvSchema` and `loadEnv` in `packages/shared/src/env.ts`.
  - The Nest bootstrap: global prefix `api`, `ServeStaticModule` with the root
    `apps/web/dist/web/browser` and `exclude: ['/api/{*path}']`, and `cookie-parser`.
  - `HealthController.live()`.
  - ESLint (typescript-eslint flat config), plus the `no-restricted-imports` rule from Global Constraints.
    The rule applies to `apps/api/src/**` except `apps/api/src/llm/**`.
- [ ] **Step 5:** Run `npm run lint && npm run format:check && npm test`. Expected: PASS. The Angular
      default spec passes too.
- [ ] **Step 6: Checkpoint** (commit only if the user asks): `feat: monorepo scaffold with env validation and liveness`.

---

### Task 2: Postgres test harness, Drizzle, `zjsonb` and the Phase 1 tables

**Files:**

- Create: `ops/db/init-roles.sh`, `apps/api/drizzle.config.ts`, `apps/api/src/db/{client.ts,zjsonb.ts}`,
  `apps/api/src/db/schema/{models,llm,workflow,backup}.ts`, `apps/api/test/support/pg.ts`,
  `packages/shared/src/{llm.ts,backup.ts}`
- Test: `apps/api/src/db/zjsonb.spec.ts`

**Interfaces:**

- Produces:
  - `zjsonb<S extends z.ZodTypeAny>(name: string, schema: S)`. This is a Drizzle `customType` with data
    `z.infer<S>` and driver `string`. `toDriver` runs `schema.parse` and then `JSON.stringify`; `fromDriver`
    runs `JSON.parse` if needed and then `schema.parse`. Invalid data throws a `ZodError`.
  - `createDb(url: string): { db: NodePgDatabase<typeof schema>; pool: pg.Pool }`
  - `startTestDb(): Promise<TestDb>`, where
    `TestDb = { urls: Record<'superuser'|'rt_migrate'|'rt_app'|'rt_backup'|'rt_verify', string>; migrate(): Promise<void>; stop(): Promise<void> }`.
    It uses `@testcontainers/postgresql` with `postgres:16-alpine`, runs `ops/db/init-roles.sh` with test
    passwords, and `migrate()` calls `runMigrations` from Task 4 (until Task 4 exists, it runs drizzle
    `migrate` only).
  - `init-roles.sh` reads `RT_MIGRATE_PASSWORD`, `RT_APP_PASSWORD`, `RT_BACKUP_PASSWORD` and
    `RT_VERIFY_PASSWORD`. It creates:
    - the four LOGIN roles;
    - database `resumetailor`, owned by `rt_migrate`;
    - `rt_verify` with `CREATEDB`.

    It also revokes `CREATE` on schema `public` from `PUBLIC`.

  - Tables. Column types are as written; `id` is a `uuid` primary key with `defaultRandom()`, and the
    `*_at` columns are `timestamptz` with `defaultNow()`.
    - `model_provider`:
      - `name text unique`
      - `kind` enum: `anthropic|openai|google|openrouter|ollama|openai_compatible`
      - `base_url text null`, `api_key_env text null`
      - `locality` enum: `local|external`
      - `created_at`
    - `model_config`:
      - `provider_id` (FK), `label text unique`
      - `current_revision_id uuid null`
      - `status` enum: `active|retired`
    - `model_config_revision`:
      - `model_config_id` (FK), `model_id text`
      - `structured_output_mode` enum: `native_schema|tool_call|prompted`
      - `supports_system_prompt bool`
      - `context_tokens int`, `max_output_tokens int`, `timeout_ms int`, `max_concurrency int`
      - `input_price_micros_per_mtok bigint`, `output_price_micros_per_mtok bigint`
      - `max_cost_per_call_micros bigint`, `monthly_budget_micros bigint null`
      - `malformed_retries int default 2`
      - `settings zjsonb(GenerationSettings)`
      - `created_at`
    - `task_model`:
      - `task_name text pk`
      - `model_config_id` (FK)
      - `fallback_model_config_ids uuid[] default '{}'`
    - `model_budget`:
      - `model_config_id` (FK), `period text` (`YYYY-MM`, UTC)
      - `limit_micros bigint`, `spent_micros bigint default 0`, `reserved_micros bigint default 0`
      - unique (`model_config_id`, `period`)
      - check `spent_micros >= 0 AND reserved_micros >= 0`
    - `prompt_version`:
      - `task_name`, `version int`, `schema_version int`
      - `template text`, `template_sha256 text`
      - `created_at`
      - unique (`task_name`, `version`)
    - `ai_call`:
      - `job_step_id uuid null`, `task_name`, `model_config_revision_id` (FK)
      - `budget_id uuid null`, `attempt int`
      - `outcome` enum: `started|succeeded|malformed|failed|possibly_billed|cached`
      - `input_tokens int null`, `output_tokens int null`
      - `reserved_micros bigint default 0`, `cost_micros bigint null`
      - `latency_ms int null`
      - `error zjsonb(AiCallError) null`
      - `started_at`, `finished_at null`
    - `ai_call_cache`:
      - `key text pk`, `task_name`
      - `model_config_revision_id`
      - `output zjsonb(z.unknown())`
      - `created_at`
    - `workflow_run`:
      - `kind text`, `subject_id uuid null`
      - `status` enum: `queued|running|awaiting_user|succeeded|failed|cancelled`
      - `awaiting zjsonb(AwaitingUserReason) null`
      - `created_at`, `updated_at`
    - `job_step`:
      - `workflow_run_id` (FK), `idx int`, `name text`
      - `status` enum: `pending|running|done|failed|awaiting_user|cancelled`
      - `input_hash text null`, `output zjsonb(z.unknown()) null`
      - `boss_job_id text null`
      - `approved_external_model_config_ids uuid[] not null default '{}'`
      - `error zjsonb(StepError) null`
      - `started_at null`, `finished_at null`
      - unique (`workflow_run_id`, `idx`)
    - `backup_run`:
      - `kind` enum: `backup|verify|drill`
      - `status` enum: `succeeded|failed`
      - `stage text null`
      - `started_at`, `finished_at`
      - `details zjsonb(BackupRunDetails)`
  - Shared Zod schemas:
    - `GenerationSettings`: `{ temperature?: number(0..2), topP?: number(0..1), seed?: int }`
    - `AwaitingUserReason`: a discriminated union on `kind`:
      - `budget_exceeded` {modelConfigId, estimateMicros, remainingMicros}
      - `call_cost_limit` {modelConfigId, estimateMicros, limitMicros}
      - `context_too_large` {modelConfigId, estimatedTokens, availableTokens}
      - `external_fallback_approval` {fromModelConfigId, toModelConfigId, preview: PreviewMessages}
      - `permanent_error` {message}
    - `StepError`: `{ message, kind: 'transient'|'malformed'|'permanent' }`
    - `AiCallError`: `{ message, statusCode?: number }`
    - `BackupRunDetails` (`packages/shared/src/backup.ts`): `{ file?: string, sizeBytes?: number, manifestSha256?: string, error?: string, counts?: Record<string, number> }`
    - `PreviewMessages`: `{ system?: string, prompt: string }`

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/db/zjsonb.spec.ts  (uses startTestDb; superuser URL for the raw insert)
it('rejects an invalid value on write', async () => {
  await expect(
    db.insert(modelConfigRevision).values({ ...validRev, settings: { temperature: 9 } as any }),
  ).rejects.toThrow(ZodError);
});
it('rejects an invalid stored value on read', async () => {
  await rawSql`UPDATE model_config_revision SET settings = '{"temperature":"hot"}'`; // as superuser, trigger disabled in this test
  await expect(db.select().from(modelConfigRevision)).rejects.toThrow(ZodError);
});
it('round-trips a valid value', async () => {
  const [row] = await db
    .insert(modelConfigRevision)
    .values({ ...validRev, settings: { temperature: 0.2 } })
    .returning();
  expect(row.settings).toEqual({ temperature: 0.2 });
});
```

- [ ] **Step 2:** Run `npm test -w apps/api -- zjsonb`. Expected: FAIL, because `zjsonb` isn't defined yet.
- [ ] **Step 3: Implement** the tables, `zjsonb`, `createDb`, `init-roles.sh` and `startTestDb`. Then run
      `npx drizzle-kit generate` to produce `apps/api/drizzle/0000_*.sql`.
- [ ] **Step 4:** Run `npm test -w apps/api -- zjsonb`. Expected: PASS. The suite needs Docker on the host.
- [ ] **Step 5: Checkpoint:** `feat(db): drizzle schema, zjsonb and testcontainers harness`.

---

### Task 3: Cloudflare Access guard, CSRF and Origin checks

**Files:**

- Create: `apps/api/src/security/{access.guard.ts,public.decorator.ts,csrf.middleware.ts}`
- Modify: `apps/api/src/app.module.ts` to register `AccessGuard` as `APP_GUARD` and apply the CSRF
  middleware to `/api/*`. Modify `apps/api/src/health/health.controller.ts` to add `@Public()`.
- Test: `apps/api/src/security/access.guard.spec.ts`, `apps/api/src/security/csrf.spec.ts`

**Interfaces:**

- Consumes: `Env` (Task 1).
- Produces:
  - `@Public()` decorator.
  - The `ACCESS_JWKS` injection token, with a default of
    `createRemoteJWKSet(new URL(\`https://${CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs\`))`.
  - `AccessGuard`:
    - It reads the `cf-access-jwt-assertion` header and calls `jwtVerify` with
      `{ issuer: \`https://${CF_ACCESS_TEAM_DOMAIN}\`, audience: CF_ACCESS_AUD, algorithms: ['RS256'] }`.
    - The lowercased `email` claim must be in `ALLOWED_EMAILS`.
    - On failure it returns 403 with the body `{"error":"forbidden"}`.
    - It sets `req.user = { email }`.
    - If `NODE_ENV==='development'` and `DEV_ACCESS_EMAIL` is set, a request whose socket address is loopback
      (`127.0.0.1` or `::1`) passes as that email. There's no other bypass.
  - CSRF middleware, a hand-rolled double-submit; it's about 20 lines, not infrastructure:
    - A `GET /api/*` without the cookie sets `XSRF-TOKEN` to 32 random bytes in base64url, with
      `SameSite=Strict; Secure; Path=/`, not HttpOnly.
    - For `POST`/`PUT`/`PATCH`/`DELETE`, the `X-XSRF-TOKEN` header must equal the cookie
      (`crypto.timingSafeEqual`), and `Origin` must equal `APP_ORIGIN`. Otherwise it returns 403
      `{"error":"csrf"}`.
    - Angular's `provideHttpClient(withXsrfConfiguration({}))` uses these default names.

- [ ] **Step 1: Write the failing tests.** They use a local JWKS from `generateKeyPair('RS256')`, override
      `ACCESS_JWKS`, and mint tokens with `SignJWT`.

```ts
it('403 without a token', () => request(srv).get('/api/settings/providers').expect(403));
it('403 with wrong aud', ...expect(403));
it('403 when expired', ...expect(403));
it('403 when email not allowlisted', ...expect(403));
it('200 with a valid token for an allowed email (case-insensitive)', ...expect(200));
it('health endpoints need no token', async () => {
  await request(srv).get('/api/health/live').expect(200);
});
it('accepts a token signed by a rotated key after JWKS refetch', async () => {
  // Review Focus 3: serve JWKS from a local http server; swap to a new key + kid; token with new kid passes
});
it('dev loopback bypass works only in development with DEV_ACCESS_EMAIL', ...);
// csrf.spec.ts
it('POST without X-XSRF-TOKEN -> 403 csrf', ...);
it('POST with matching token but foreign Origin -> 403 csrf', ...);
it('POST with matching token and APP_ORIGIN -> passes to handler', ...);
```

- [ ] **Step 2:** Run `npm test -w apps/api -- security`. Expected: FAIL.
- [ ] **Step 3: Implement** the guard, the decorator and the middleware as specified above.
- [ ] **Step 4:** Run `npm test -w apps/api -- security`. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(security): Cloudflare Access JWT guard and CSRF/origin checks`.

---

### Task 4: Roles, grants, immutability triggers and the migrate command

**Files:**

- Create: `apps/api/src/db/{immutability.ts,migrate.ts}`, `apps/api/src/jobs/boss.ts`
- Test: `apps/api/src/db/roles.spec.ts`, `apps/api/src/db/immutability.spec.ts`

**Interfaces:**

- Consumes: `startTestDb` (Task 2).
- Produces:
  - `IMMUTABLE_TABLES`. It holds the **full spec list** (§12): `fact_revision`, `fact_revision_decision`,
    `document_version`, `application_submission`, `job_posting_revision`, `model_config_revision`,
    `template_version`, `scoring_version`, `prompt_version`, `stored_file`.
    - `stored_file` uses a guarded trigger instead: it raises only when `OLD.version_owned` is true. That
      column is added in Phase 2, and until the table exists the entry is skipped.
  - `applyRolesAndImmutability(client: pg.ClientBase): Promise<void>`. It is idempotent and runs as
    `rt_migrate`:
    - GRANT USAGE on schemas `public` and `pgboss`, and `SELECT, INSERT, UPDATE, DELETE` on all tables in
      `public`, to `rt_app`.
    - Then REVOKE `UPDATE, DELETE` from `rt_app` on each **existing** table in `IMMUTABLE_TABLES`.
    - REVOKE all on `backup_run` from `rt_app`, then GRANT `SELECT` (health reads it).
    - GRANT `USAGE` on sequences to `rt_app`.
    - `rt_backup`: `SELECT` on all tables and sequences in `public` and `pgboss`, plus `INSERT` on
      `backup_run`.
    - pg-boss runtime grants for `rt_app` (Context7, "Runtime roles"):
      - `SELECT, INSERT, UPDATE, DELETE` on every `pgboss` table **except** `bam` (`SELECT` only) and
        `version` (`SELECT` plus
        `GRANT UPDATE (cron_on, flow_on, reindex_on, monitor_backoff_on) ON pgboss.version`).
    - `CREATE OR REPLACE FUNCTION rt_forbid_mutation()` (owner `rt_migrate`). It raises
      `'% is append-only'` using `TG_TABLE_NAME`.
    - On each existing immutable table: `DROP TRIGGER IF EXISTS rt_immutable` and then
      `CREATE TRIGGER rt_immutable BEFORE UPDATE OR DELETE ... FOR EACH ROW EXECUTE FUNCTION rt_forbid_mutation()`.
  - `runMigrations(migrateUrl: string): Promise<void>`. In order:
    1. Drizzle `migrate()`, on a pool with `max: 1`.
    2. `new PgBoss({ connectionString: migrateUrl, migrate: true })` with `start()`, then
       `createQueue` for every `QUEUES` entry with its options, then `stop()`.
    3. `applyRolesAndImmutability`.
  - CLI `apps/api/src/db/migrate.ts`, which reads `MIGRATE_DATABASE_URL` (exposed as
    `npm run db:migrate`).
  - `QUEUES = { workflowAdvance: 'workflow.advance' } as const` and
    `QUEUE_OPTIONS = { retryLimit: 3, retryBackoff: true, retryDelayMax: 300, expireInSeconds: 24 * 3600, heartbeatSeconds: 60 }`.
  - `createBoss(appUrl: string): PgBoss`, with `migrate: false`.
  - **Rule:** a later migration that deliberately rewrites rows in an immutable table must run
    `ALTER TABLE … DISABLE TRIGGER rt_immutable` and `ENABLE` again inside the same migration file. Put this
    rule in a comment at the top of `immutability.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// roles.spec.ts
it('rt_app cannot run DDL', async () => {
  await expect(asApp`CREATE TABLE x (id int)`).rejects.toThrow(/permission denied/);
});
it('rt_app cannot insert into backup_run; rt_backup can', ...);
it('rt_app cannot INSERT/UPDATE pgboss.bam', ...);
it('pg-boss starts as rt_app with migrate:false after runMigrations', async () => {
  const boss = createBoss(urls.rt_app); await boss.start(); await boss.stop();
});
it('pg-boss refuses to start as rt_app with migrate:false on an unmigrated database', async () => {
  // fresh TestDb without migrate(): expect boss.start() to reject
});
it('runMigrations is idempotent (run twice)', ...);
// immutability.spec.ts — for each existing table in IMMUTABLE_TABLES (Phase 1: model_config_revision, prompt_version)
it.each(existingImmutable)('%s: UPDATE and DELETE fail as rt_app', ...rejects /permission denied/);
it.each(existingImmutable)('%s: UPDATE and DELETE fail as rt_migrate (owner) via trigger', ...rejects /append-only/);
it('INSERT still works as rt_app', ...);
it('a table added later to IMMUTABLE_TABLES gets the trigger on the next runMigrations', async () => {
  // create table fact_revision(id int) as rt_migrate, rerun applyRolesAndImmutability, assert trigger present
});
```

- [ ] **Step 2:** Run `npm test -w apps/api -- roles immutability`. Expected: FAIL.
- [ ] **Step 3: Implement** the functions listed under Interfaces. Switch `startTestDb().migrate()` to
      `runMigrations(urls.rt_migrate)`.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(db): roles, pg-boss runtime grants, DB-enforced immutability, migrate command`.

---

### Task 5: Workflow engine (`workflow_run` and `job_step` on pg-boss)

**Files:**

- Create: `apps/api/src/jobs/{workflow.service.ts,step-registry.ts,jobs.module.ts}`
- Test: `apps/api/src/jobs/workflow.spec.ts`

**Interfaces:**

- Consumes: `createBoss`, `QUEUES` and `QUEUE_OPTIONS` (Task 4), and `createDb` (Task 2).
- Produces:
  - `type StepContext = { runId: string; stepId: string; stepIdx: number; signal: AbortSignal; previous: Record<string, unknown>; approvedExternalModelConfigIds: string[]; db: Db }`
  - `type StepHandler = (ctx: StepContext) => Promise<unknown>`. It returns the step output.
  - `registerWorkflow(kind: string, steps: { name: string; handler: StepHandler }[]): void`
  - The `WorkflowService` methods:
    - `startRun(kind: string, subjectId: string | null): Promise<string>`. In **one Drizzle transaction**
      it inserts the `workflow_run` and every `job_step` (status `pending`), then calls
      `boss.send(QUEUES.workflowAdvance, { runId }, { db: fromDrizzle(tx, sql), singletonKey: \`${runId}:0\` })`.
    - `cancelRun(runId: string): Promise<void>`. It marks the run and the pending or running steps
      `cancelled` and calls `boss.cancel(QUEUES.workflowAdvance, stepBossJobId)`.
    - `resumeRun(runId: string, opts?: { approveExternalModelConfigId?: string }): Promise<void>`. It applies
      only when the run is `awaiting_user`. It adds to the step's `approved_external_model_config_ids` if given,
      sets the run back to `queued`, and enqueues the advance in the same transaction.
  - The worker `boss.work(QUEUES.workflowAdvance, handler)`. For each job, the handler:
    1. Loads the run, which must be `queued` or `running`, and takes the first step that isn't `done`.
    2. If the step is `running` with a non-null `started_at`, it treats this as a recovery: it runs
       `markPossiblyBilled(stepId)` (Task 6) first.
    3. Sets the step to `running` and stores `boss_job_id`.
    4. Calls the handler with `signal: job.signal`.
    5. On success, in **one transaction**: `UPDATE job_step SET status='done', output=…` **guarded by
       `WHERE status='running'`**. If zero rows are updated, it does nothing, because another attempt
       already saved the result. It then enqueues the next advance (`singletonKey`
       `${runId}:${idx+1}`) or marks the run `succeeded`.
    6. On `AwaitingUserError`, it sets the step and run to `awaiting_user` with `awaiting = err.reason` and
       returns normally, so pg-boss doesn't retry.
    7. On `PermanentTaskError`, it marks the step and run `failed` and returns normally.
    8. On any other error, it rethrows so pg-boss retries with `QUEUE_OPTIONS`. After the last retry, the
       job's `failed` hook marks the step and run `failed`. Register it with `boss.work`'s
       `onComplete`/failed-state handling, following the pg-boss docs on Context7.
  - `AwaitingUserError(reason: AwaitingUserReason)` and `PermanentTaskError(message)` both live in
    `apps/api/src/llm/errors.ts`. Create them here and Task 6 extends the file.

- [ ] **Step 1: Write the failing tests.** They register a test-only workflow `test.three` with steps
      a, b and c.

```ts
it('runs steps in order and saves each output once', ...);           // outputs a,b,c; run succeeded
it('does not re-run a done step after a crash', async () => {
  // step b throws a "crash" after a's done; worker restarted (new boss instance); a's handler call count stays 1
});
it('recovers a job whose worker died (heartbeat) and saves exactly one result', async () => {
  // step b handler hangs; stop boss without graceful drain; new boss with heartbeatSeconds small (test override); b completes once
});
it('cancelRun aborts the in-flight handler via ctx.signal', ...);    // handler sees signal.aborted
it('AwaitingUserError parks the run without pg-boss retries', ...);  // attempts === 1, run.status awaiting_user
it('resumeRun continues from the parked step', ...);
it('startRun rolls back the job if the transaction fails', ...);     // throw after send inside tx → no job in pgboss.job
```

- [ ] **Step 2:** Run `npm test -w apps/api -- workflow`. Expected: FAIL.
- [ ] **Step 3: Implement** the service and the worker as specified above. Tests may lower
      `heartbeatSeconds` and `expireInSeconds` through a constructor option.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(jobs): durable workflow engine on pg-boss`.

---

### Task 6: Model layer core: providers, locality, tasks, `runTask`, `ai_call` and the cache

**Files:**

- Create: `apps/api/src/llm/{providers.ts,locality.ts,tasks.ts,run-task.ts,output.ts,errors.ts,cache.ts,tasks/connection-test.ts,llm.module.ts}`
- Test: `apps/api/src/llm/{locality,run-task,output,cache,tasks}.spec.ts`

**Interfaces:**

- Consumes: the tables (Task 2) and `StepContext` (Task 5).
- Produces:
  - `assertLocality(p: { locality: 'local'|'external'; baseUrl: string | null }, resolve?: (host) => Promise<string[]>): Promise<void>`.
    - It throws when a `local` provider's base URL hostname resolves to **any** address that `ipaddr.js`
      classifies as `unicast` (public).
    - `local` with no base URL is invalid.
    - `external` is always allowed.
  - `createLanguageModel(provider: ModelProviderRow, rev: ModelConfigRevisionRow, env: Env): LanguageModel`. It
    maps each provider kind to its package:
    - anthropic → `@ai-sdk/anthropic`
    - openai → `@ai-sdk/openai`
    - google → `@ai-sdk/google`
    - openrouter → `@openrouter/ai-sdk-provider`
    - ollama → `ollama-ai-provider-v2`
    - openai_compatible → `@ai-sdk/openai-compatible` with
      `supportsStructuredOutputs: rev.structured_output_mode === 'native_schema'`

    The API key comes from `env[provider.api_key_env]`.

  - `defineTask<I, O extends z.ZodTypeAny>(def: { name: string; promptVersion: number; schemaVersion: number; schema: O; system: string; buildPrompt: (input: I) => string }): TaskDef<I, O>`
  - `syncPromptVersions(db, tasks: TaskDef[]): Promise<void>`. It runs on startup.
    - It inserts any missing `(task_name, version)` row with `template` = `system` plus a stable
      serialization of `buildPrompt.toString()`, and its sha256.
    - If the row exists **with a different sha**, it throws
      `Prompt for <task> changed without bumping promptVersion`.
  - `runTask<I, O>(task: TaskDef<I, O>, input: I, opts: { stepId?: string; signal?: AbortSignal; bypassCache?: boolean; approvedExternalModelConfigIds?: readonly string[]; redaction?: ContactInfo | null }): Promise<{ output: z.infer<O>; cached: boolean; aiCallIds: string[] }>`
  - The flow for each model attempt:
    1. Resolve the chain (Task 8). Phase 1 tests use the primary only.
    2. Look up the cache unless `bypassCache` is set.
    3. Run the preflight (Task 7).
    4. Insert `ai_call` with `outcome='started'`, `reserved_micros`.
    5. Call `generateText({ model, system, prompt, output: Output.object({ schema }), maxRetries: 0, abortSignal: AbortSignal.any([signal, AbortSignal.timeout(rev.timeout_ms)]), ...settings })`.
       - For `tool_call` mode, pass the `mode` the provider supports, checked on Context7 when building.
       - For `prompted` mode, call `generateText` without `output`, with the JSON Schema
         (`z.toJSONSchema(schema)`) appended to the prompt, and parse with `parsePromptedJson`.
    6. On a Zod or JSON failure, update the row to `outcome='malformed'` and retry with the error message fed
       back as an extra user turn, up to `rev.malformed_retries` times.
    7. On success, update the row to `succeeded` with tokens, `cost_micros` and latency, settle the budget,
       and write the cache.
  - `parsePromptedJson(text: string): unknown`. It strips a leading or trailing ` ```json ` fence and
    any surrounding prose before the first `{` or after the last `}`, then calls `JSON.parse`.
  - `classifyError(e: unknown): 'transient' | 'malformed' | 'permanent'`:
    - `transient`: `APICallError` with status 408, 409, 429 or ≥500, or `isRetryable`; network errors;
      `AbortSignal.timeout`.
    - `malformed`: `NoObjectGeneratedError`, `TypeValidationError`, `JSONParseError`, `ZodError`.
    - `permanent`: 401/403/404/400, or a user cancel (`signal.aborted` without a timeout).
  - Errors are surfaced like this:
    - `transient` is rethrown, so the pg-boss retry handles it.
    - `permanent` is thrown as `PermanentTaskError`.
    - Running out of malformed retries counts as `transient` at the job level, so the job retries.
  - `markPossiblyBilled(stepId: string): Promise<void>`. It updates
    `ai_call SET outcome='possibly_billed', finished_at=now() WHERE job_step_id=$1 AND outcome='started'`
    In Task 6 it only marks the rows. Task 7 extends it to settle each row's budget **at its reserved
    amount** with `settle(db, row.budget_id, row.reserved_micros, row.reserved_micros)`.
  - `cacheKey(parts: { task: string; promptVersion: number; schemaVersion: number; input: unknown; modelConfigRevisionId: string; settings: GenerationSettings }): string`.
    It is the sha256 hex of `safe-stable-stringify(parts)`.
  - `getCached` and `putCached`. With `bypassCache`, the lookup is skipped and the new result overwrites
    the entry (upsert).
  - `connectionTestTask`: `defineTask({ name: 'connection_test', promptVersion: 1, schemaVersion: 1, schema: z.object({ ok: z.literal(true), echo: z.string() }), ... })`.

- [ ] **Step 1: Write the failing tests.** They use `MockLanguageModelV4` from `ai/test` (check the exact
      export name on Context7) and a test DB.

````ts
// locality.spec.ts
it('rejects local provider whose host resolves to a public IP', async () => {
  await expect(assertLocality({ locality: 'local', baseUrl: 'http://evil.example' }, async () => ['93.184.216.34'])).rejects.toThrow();
});
it('accepts host.docker.internal -> 172.17.0.1 and localhost -> 127.0.0.1', ...);
it('rejects when any resolved address is public (mixed answers)', ...);
// output.spec.ts  (Review Focus 5)
it('parses fenced JSON with surrounding prose', () => {
  expect(parsePromptedJson('Here:\n```json\n{"ok":true,"echo":"x","extra":1}\n```')).toEqual({ ok: true, echo: 'x', extra: 1 });
});
// run-task.spec.ts
it('native_schema: valid output on first try -> one ai_call succeeded with tokens and cost', ...);
it('prompted: unknown keys are stripped and fenced output counts as first-try success', ...);
it('malformed then valid -> two ai_call rows (malformed, succeeded); second prompt includes the validation error', ...);
it('malformed beyond malformed_retries -> transient error rethrown; every attempt logged', ...);
it('401 -> PermanentTaskError, not retried', ...);
it('a started ai_call left by a crash becomes possibly_billed and keeps its reserved cost', ...);
it('passes the abort signal to the model call', ...);
// cache.spec.ts
it('same inputs hit the cache and log outcome=cached without calling the model', ...);
it('changing promptVersion or schemaVersion misses the cache', ...);
it('bypassCache calls the model and overwrites the entry', ...);
// tasks.spec.ts
it('syncPromptVersions throws when a prompt changes without a version bump', ...);
````

- [ ] **Step 2:** Run `npm test -w apps/api -- llm`. Expected: FAIL.
- [ ] **Step 3: Implement** the functions above. Confirm on Context7 the AI SDK details: `Output.object`, the
      error classes, the mock model's name, and `providerOptions`/`mode` for `tool_call`.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(llm): provider-neutral runTask with structured output, ai_call log and cache`.

---

### Task 7: Preflight checks: context, per-call cost and atomic budget reservation

**Files:**

- Create: `apps/api/src/llm/budget.ts`
- Modify: `apps/api/src/llm/run-task.ts`, to call `preflight` before each attempt and
  `settle`/`release` after it; and `markPossiblyBilled` (Task 6), to settle at the reserved amount.
- Test: `apps/api/src/llm/budget.spec.ts`

**Interfaces:**

- Produces:
  - `estimateTokens(text: string): number` = `Math.ceil(text.length / 3)`. This is deliberately
    conservative.
  - `estimateCostMicros(rev, inputTokens: number): bigint`, computed as
    `ceil(inputTokens * rev.input_price / 1e6) + ceil(rev.max_output_tokens * rev.output_price / 1e6)`
    in bigint arithmetic.
  - `currentPeriod(now: Date): string`, which gives `YYYY-MM` in UTC.
  - `reserve(db, modelConfigId: string, limitMicros: bigint, estimate: bigint, now: Date): Promise<{ budgetId: string } | null>`.
    It first runs `INSERT … ON CONFLICT (model_config_id, period) DO NOTHING`, then exactly:

```sql
UPDATE model_budget SET reserved_micros = reserved_micros + $est
WHERE model_config_id = $id AND period = $period
  AND spent_micros + reserved_micros + $est <= limit_micros
RETURNING id
```

- `settle(db, budgetId: string, reserved: bigint, actual: bigint)` sets
  `reserved -= reserved, spent += actual` **on that `budgetId`**, whatever the current month.
- `release(db, budgetId, reserved)`.
- `preflight(task, rev, promptText): { estimate: bigint; inputTokens: number }`. It throws
  `AwaitingUserError`:
  - `context_too_large`, when `inputTokens > rev.context_tokens - rev.max_output_tokens`;
  - `call_cost_limit`, when `estimate > rev.max_cost_per_call_micros`;
  - `budget_exceeded`, when `reserve` returns null. Skip the budget when `monthly_budget_micros` is null
    **and** both prices are 0.
- Release the reservation when the call fails **before** sending (a thrown preflight or a construction
  error). After sending, settle with the actual cost, or with the reservation if the usage is unknown.

- [ ] **Step 1: Write the failing tests**

```ts
it('10 concurrent reservations against a budget that fits 3 -> exactly 3 succeed; spent+reserved never exceeds limit', async () => {
  const results = await Promise.all(Array.from({ length: 10 }, () => reserve(db, cfg, 300n, 100n, now)));
  expect(results.filter(Boolean)).toHaveLength(3);
});
it('runTask: 10 parallel calls, budget fits 3 -> 3 model calls, 7 AwaitingUserError(budget_exceeded)', ...);
it('context_too_large is raised before any model call or ai_call row', ...);
it('call_cost_limit is raised before any model call', ...);
it('a reservation made in December settles against December even when settled in January', async () => {
  // Review Focus 2
});
it('preflight failure releases the reservation', ...);
it('markPossiblyBilled settles a started call at its reserved amount (reserved -> spent)', ...);
```

- [ ] **Step 2:** Run `npm test -w apps/api -- budget`. Expected: FAIL.
- [ ] **Step 3: Implement** the budget functions above and wire them into `runTask`.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(llm): atomic budget reservation and preflight limits`.

---

### Task 8: Fallback chain and the local→external approval rule

**Files:**

- Modify: `apps/api/src/llm/run-task.ts`
- Create: `apps/api/src/llm/chain.ts`
- Test: `apps/api/src/llm/chain.spec.ts`

**Interfaces:**

- Produces:
  - `resolveChain(db, taskName: string): Promise<ChainEntry[]>`, where
    `ChainEntry = { config, revision, provider }`. It is ordered primary first, then
    `fallback_model_config_ids`, and skips retired configs.
  - `runTask` walks the chain. It moves on to the next entry only after the current one fails with
    `transient` or runs out of malformed retries. A `permanent` error doesn't fall back.
  - When the **primary** is `local` and the next entry is `external`:
    - If `opts.approvedExternalModelConfigIds` includes `next.config.id`, continue.
    - Otherwise throw `AwaitingUserError({ kind: 'external_fallback_approval', fromModelConfigId, toModelConfigId, preview })`.
      `preview` is the exact `{ system, prompt }` that would be sent, **after redaction** (Task 9).
  - Moves from local to local, or external to external, happen automatically, each logged at `warn` with
    the task and both model ids.

- [ ] **Step 1: Write the failing tests**

```ts
it('local primary fails transiently -> local fallback is called automatically', ...);
it('local primary fails -> external fallback is NEVER called without approval', async () => {
  const external = new MockLanguageModelV4({ doGenerate: vi.fn() });
  await expect(runTask(...)).rejects.toBeInstanceOf(AwaitingUserError);
  expect(external.doGenerate).not.toHaveBeenCalled();
});
it('the awaiting reason carries the redacted preview', ...);
it('with its config approved, the external fallback runs', ...);
it('end-to-end through the workflow: park -> resumeRun(approve) -> succeeds', ...);
it('permanent error on primary does not fall back', ...);
```

- [ ] **Step 2:** Run `npm test -w apps/api -- chain`. Expected: FAIL.
- [ ] **Step 3: Implement** `resolveChain` and the chain walk as specified above.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(llm): fallback chain; never local->external without approval`.

---

### Task 9: Contact redaction and the "what will be sent" preview

**Files:**

- Create: `apps/api/src/llm/redact.ts`
- Modify: `apps/api/src/llm/run-task.ts`, to redact only when `provider.locality === 'external'` and
  restore inside the parsed output's strings.
- Test: `apps/api/src/llm/redact.spec.ts`

**Interfaces:**

- Produces:
  - `type ContactInfo = { name?: string; emails?: string[]; phones?: string[]; addressLines?: string[]; urls?: string[] }`.
    It lives in `packages/shared/src/llm.ts`.
  - `redactContacts(text: string, info: ContactInfo | null): { text: string; map: Record<string, string> }`. It
    replaces:
    - the known values, case-insensitively;
    - any email matched by a regex;
    - any phone number found by `libphonenumber-js` `findPhoneNumbersInText` (default country `US`);
    - any `linkedin.com/…`, `github.com/…` or other `http(s)://` profile URL.

    The placeholders are `[[CONTACT_NAME]]`, `[[CONTACT_EMAIL_1]]`, `[[CONTACT_PHONE_1]]`,
    `[[CONTACT_ADDRESS_1]]` and `[[CONTACT_URL_1]]`. The same value always gets the same placeholder.

  - `restoreContacts<T>(value: T, map): T`. It walks the strings deeply and swaps the placeholders back.
  - `previewTask(task, input, opts): Promise<{ modelConfigId: string; locality: 'local'|'external'; messages: PreviewMessages }>`.
    It returns exactly what `runTask` would send to the chain's primary.

- [ ] **Step 1: Write the failing tests**

```ts
it('redacts name, email, phone (several formats), LinkedIn and GitHub URLs', ...);
it('restores placeholders inside nested output objects', ...);
it('external provider receives no contact values (assert on the mock model prompt)', ...);
it('local provider receives the text unredacted', ...);
it('previewTask matches what the mock model actually received', ...);
it('a posting saying "include the applicant phone" still gets only placeholders', ...);
```

- [ ] **Step 2:** Run `npm test -w apps/api -- redact`. Expected: FAIL.
- [ ] **Step 3: Implement** the redaction functions above.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(llm): contact redaction for external providers and send preview`.

---

### Task 10: Settings API and the minimal Angular shell (Settings, Backups)

**Files:**

- Create: `packages/shared/src/settings.ts`, `apps/api/src/settings/{settings.controller.ts,settings.service.ts}`,
  `apps/web/src/app/{app.routes.ts,app.config.ts}`,
  `apps/web/src/app/settings/{providers.page.ts,models.page.ts,tasks.page.ts}`,
  `apps/web/src/app/backups/backups.page.ts`
- Test: `apps/api/src/settings/settings.e2e.spec.ts`, `apps/web/src/app/settings/models.page.spec.ts`

**Interfaces:**

- Consumes: `assertLocality`, `runTask` and `connectionTestTask` (Task 6), and `AccessGuard` (Task 3).
- Produces. All bodies are validated by the shared Zod schemas, with a 400 on failure.
  - `GET` and `POST /api/settings/providers`. On POST, `assertLocality` runs and its failure gives a 400.
    `api_key_env` must be one of the provider key vars from Task 1. Key **values** are never accepted or
    returned; the response shows `apiKeyPresent: boolean`.
  - `GET` and `POST /api/settings/models`. A POST creates a `model_config` plus its first revision.
  - `POST /api/settings/models/:id/revisions` creates a **new** revision and moves `current_revision_id`.
    Revisions are never edited.
  - `PATCH /api/settings/models/:id/retire`.
  - `GET` and `PUT /api/settings/tasks/:taskName`, which sets the primary and the fallbacks.
  - `POST /api/settings/models/:id/test` runs `connection_test` with `bypassCache: true`. It returns
    `{ ok: true, latencyMs }`, or
    `{ ok: false, reason: 'unreachable'|'auth'|'malformed'|'timeout'|'other', message }`. It never returns a
    5xx for a provider failure.
  - `GET /api/settings/budgets` returns the current period per model: limit, spent, reserved, and the
    count of `possibly_billed` calls.
  - `GET /api/backups/status` returns the last backup, last verify and last drill as
    `{ at, status, stage }`. This is the authenticated detailed view; health stays dataless.
  - Angular:
    - `provideHttpClient(withXsrfConfiguration({}))`.
    - Routes `/settings/providers`, `/settings/models`, `/settings/tasks` and `/backups`.
    - Plain forms built on signals. The Models page has a "Test connection" button that shows the result
      reason.
    - Layout: forms that work, without design polish. Phase 2 brings the real UI.

- [ ] **Step 1: Write the failing tests**

```ts
it('POST provider with local locality and public base URL -> 400', ...);
it('provider responses never include key values; apiKeyPresent reflects env', ...);
it('model revision POST creates a new row and old revision is unchanged', ...);
it('test connection against an unreachable local base URL -> 200 {ok:false, reason:"unreachable"}', async () => {
  // Review Focus 1: base_url http://127.0.0.1:1 (nothing listening)
});
it('test connection with mock success -> {ok:true}', ...);
// models.page.spec.ts
it('shows the reason text after a failed connection test', ...);
```

- [ ] **Step 2:** Run `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** the endpoints and the pages listed above.
- [ ] **Step 4:** Run `npm run lint && npm run format:check && npm test`. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat: settings API and minimal settings/backups UI`.

---

### Task 11: The health endpoint with backup freshness, and `db:validate`

**Files:**

- Modify: `apps/api/src/health/health.controller.ts`
- Create: `apps/api/src/db/validate.ts`
- Test: `apps/api/src/health/health.spec.ts`, `apps/api/src/db/validate.spec.ts`

**Interfaces:**

- Produces:
  - `GET /api/health` (`@Public()`) returns `200 {"status":"ok"}`, or `503 {"status":"degraded"}`
    (no other data) when any of these holds:
    - the DB query fails;
    - pg-boss isn't started;
    - the latest successful `backup` is older than **36h**, or there is none;
    - the latest successful `verify` is older than **8 days**, or there is none;
    - the latest `verify` row is `failed`.
  - `validateDatabase(url: string, manifest?: BackupManifest): Promise<ValidationReport>`:
    - It selects every row of every table in the Drizzle schema through Drizzle, so `zjsonb` parses each
      JSONB value. It reads in batches of 500.
    - With a manifest, it compares the per-table row counts. It also compares `stored_file` sha256 values
      when that table exists.
    - It returns `{ ok: boolean; tableErrors: { table: string; rowId?: string; error: string }[]; countMismatches: { table: string; expected: number; actual: number }[]; hashMismatches: string[] }`.
  - CLI `npm run db:validate -- [--manifest-stdin]` prints the report as JSON and exits 1 if not `ok`. It
    reads `DATABASE_URL`.
  - `BackupManifest` (shared): `{ createdAt: string; snapshotId: string; migration: { drizzle: string; pgboss: number }; counts: Record<string, number>; storedFiles: Record<string, string> }`.

- [ ] **Step 1: Write the failing tests**

```ts
it('503 with no backup_run rows', ...);
it('200 with a backup 1h ago and verify 2 days ago', ...);
it('503 when last backup is 37h old', ...);
it('503 when the latest verify failed even if an older one succeeded', ...);
it('503 body contains only {status}', ...);
it('validateDatabase flags a row whose JSONB violates its schema (inserted as superuser)', ...);
it('validateDatabase reports count mismatches against a manifest', ...);
```

- [ ] **Step 2:** Run `npm test -w apps/api -- health validate`. Expected: FAIL.
- [ ] **Step 3: Implement** the health checks and `validateDatabase` as specified above.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat: health with backup freshness and db:validate`.

---

### Task 12: Host backups: encrypted, off-site, restore-checked, with retention

**Before starting, ask the user for:**

- the off-site rclone remote;
- permission to `apt install age rclone` on the host;
- permission to install the systemd units.

Don't guess the remote.

**Files:**

- Create: `ops/backup/{lib.sh,backup.sh,verify-restore.sh,record-drill.sh,prune.mjs,install.sh,RESTORE.md}`
- Create: `ops/backup/systemd/resumetailor-{backup,verify}.{service,timer}`, `ops/backup/test/run.sh`
- Test: `ops/backup/prune.spec.mjs` (Vitest, part of `npm test`) and `ops/backup/test/run.sh`
  (`npm run test:backup`; needs Docker, age and rclone).

**Interfaces:**

- Host config in `/root/.config/resumetailor/`, mode 700:
  - `backup.env` holds:
    - `COMPOSE_FILE=/srv/CodeServer/ResumeTailor/docker-compose.yml`
    - `RT_BACKUP_PASSWORD`, `RT_VERIFY_PASSWORD`
    - `AGE_RECIPIENT=age1…`
    - `RCLONE_REMOTE=<remote>:resumetailor`
    - `LOCAL_DIR=/srv/backups/resumetailor`
  - `backup.key` holds the age identity, mode 600.
  - `rclone.conf`.
- `lib.sh` defines:
  - `pg_exec` = `docker compose -f "$COMPOSE_FILE" exec -T -e PGPASSWORD=… postgres`. Tests override it
    through `PG_EXEC`.
  - `record_run kind status stage details_json`. It INSERTs into `backup_run` as `rt_backup`.
  - `trap` handlers that call `record_run … failed <stage>` on any error.
- `backup.sh`. Stage names: `snapshot`, `manifest`, `dump`, `encrypt`, `offsite`, `prune`.
  1. Start a `psql` coprocess as `rt_backup`, and run
     `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();`.
  2. In that same session, build the manifest JSON. The counts use the following SQL; the per-table
     `stored_file` sha256 values are included when that table exists.
     ```sql
     SELECT json_object_agg(table_schema||'.'||table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint)
     FROM information_schema.tables WHERE table_schema IN ('public','pgboss') AND table_type='BASE TABLE';
     ```
  3. `pg_dump -Fc --snapshot="$SNAP" -U rt_backup resumetailor | age -r "$AGE_RECIPIENT" > "$LOCAL_DIR/rt-$TS.dump.age"`.
     The dump is streamed, so plaintext never touches disk.
  4. Encrypt the manifest to `rt-$TS.manifest.json.age`, then `COMMIT` the coprocess.
  5. Run `rclone copy` of both files to `$RCLONE_REMOTE`. A failure records `failed`/`offsite`, but the
     local files are kept (Review Focus 4).
  6. Prune local and remote with `prune.mjs`.
  7. `record_run backup succeeded`, with file, size and counts.
- `prune.mjs` exports `selectKeep(names: string[], now: Date): Set<string>`:
  - Names have the form `rt-YYYYMMDDTHHMMSSZ.*`, and the timestamp pairs a dump with its manifest.
  - Keep the newest timestamp per UTC day for the last 7 days, per ISO week for the last 8 weeks, and per
    month for the last 12 months.
  - Its CLI prints the names to delete.
- `verify-restore.sh`. Stage names: `download`, `decrypt`, `restore`, `validate`, `compare`, `cleanup`.
  1. `rclone copy` the newest pair from **`$RCLONE_REMOTE`** into a `mktemp -d` directory (mode 700).
  2. Create the scratch database: `DROP DATABASE IF EXISTS rt_scratch; CREATE DATABASE rt_scratch` as
     `rt_verify`.
  3. `age -d -i backup.key dump.age | pg_exec pg_restore -U rt_verify -d rt_scratch --no-owner --no-privileges`.
  4. `age -d -i backup.key manifest.age | docker compose run --rm --no-deps -T -e DATABASE_URL=postgres://rt_verify:…@postgres/rt_scratch web npm run db:validate -- --manifest-stdin`.
  5. Record `verify succeeded` or `failed`, drop `rt_scratch`, and remove the temp directory, in a `trap`.
- `record-drill.sh <YYYY-MM-DD> <note>` inserts `kind='drill'`.
- `install.sh` installs the units:
  - `resumetailor-backup.timer`: `OnCalendar=*-*-* 03:15 UTC`, `Persistent=true`.
  - `resumetailor-verify.timer`: `OnCalendar=Sun *-*-* 04:30 UTC`, `Persistent=true`.

  Both services are `Type=oneshot`, run as root and use `EnvironmentFile=/root/.config/resumetailor/backup.env`.

- `RESTORE.md` is the one-page runbook a person follows on a **different machine**, with only the copy in
  the password manager. It covers:
  - installing Docker, age and rclone;
  - recreating `rclone.conf` from the password manager;
  - cloning the repo;
  - `docker compose up -d postgres` with new role passwords;
  - `rclone copy`, then `age -d`, then `pg_restore --no-owner`;
  - `db:migrate` (to restore grants and triggers);
  - `docker compose up -d web`;
  - opening the newest submission;
  - `record-drill.sh` on the main server.

  It also says what is stored where in the password manager: the age identity line, `rclone.conf`, and
  this runbook.

- [ ] **Step 1: Write the failing tests**

```js
// prune.spec.mjs
it('keeps 7 daily, 8 weekly, 12 monthly and nothing else', ...);       // generate 400 days of nightly names
it('keeps dump and manifest of the same timestamp together', ...);
// ops/backup/test/run.sh (bash, set -euo pipefail; spins its own compose project "rt-backuptest",
// local rclone remote ":local:$TMP/offsite", throwaway age key)
#  1. migrate + seed rows; start a background writer inserting into ai_call_cache every 50ms
#  2. backup.sh -> succeeded; stop writer
#  3. verify-restore.sh -> succeeded; manifest counts == restored counts (writer rows after snapshot excluded)
#  4. corrupt one JSONB row in a fresh backup (superuser) -> verify-restore records failed/validate
#  5. point RCLONE_REMOTE at an unwritable path -> backup.sh records failed/offsite AND local .age files exist (Review Focus 4)
#  6. docker compose run --rm web sh -c 'test ! -e /root/.config/resumetailor && test ! -e /srv/backups' succeeds
#  7. no plaintext dump in LOCAL_DIR or TMP (find -name '*.dump' is empty)
```

Also add `apps/api/src/compose.spec.ts`. It parses `docker-compose.yml` with `yaml` and asserts that:

- no `web` volume mounts `/root` or `/srv/backups`;
- `web` sets no `RT_*_PASSWORD` variable except through `DATABASE_URL` for `rt_app`.

- [ ] **Step 2:** Run `npm test` and `npm run test:backup`. Expected: FAIL.
- [ ] **Step 3: Implement** the scripts, the systemd units and `RESTORE.md`, as specified above.
- [ ] **Step 4:** Run `npm test && npm run test:backup`. Expected: PASS.
- [ ] **Step 5: Checkpoint:** `feat(ops): encrypted off-site backups with weekly restore verification`.

---

### Task 13: Docker image, production compose, deploy and the first drill

**Files:**

- Create: `Dockerfile`, `docker-compose.yml` (written as specified in Task 12's compose test), `.env.example`
- Test: the compose spec (Task 12) plus manual deployment checks.

**Interfaces:**

- `Dockerfile` is multi-stage on `node:22-bookworm-slim`.
  - The build stage runs `npm ci` and `npm run build`.
  - The runtime stage installs `fonts-crosextra-carlito` and `fonts-liberation2`. Typst, poppler-utils and
    LibreOffice come in Phase 2 and 3.
  - It copies `dist`, `node_modules --omit=dev` and `apps/api/drizzle`.
  - `NODE_ENV=production`, `USER node`, `CMD ["node","apps/api/dist/main.js"]`.
  - `HEALTHCHECK` is defined in compose:
    `node -e "fetch('http://localhost:3000/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`.
- `docker-compose.yml`:
  - `postgres`:
    - `image: postgres:16-alpine`
    - env `POSTGRES_PASSWORD` and the four `RT_*_PASSWORD` variables, for the init script only
    - volume `pgdata`
    - `./ops/db/init-roles.sh:/docker-entrypoint-initdb.d/10-roles.sh:ro`
    - a `pg_isready` healthcheck
    - `restart: unless-stopped`
    - the `wud.tag.include` label
    - **no published port**
  - `web`:
    - `build: .`
    - `ports: ["3020:3000"]`
    - env:
      - `DATABASE_URL=postgres://rt_app:${RT_APP_PASSWORD}@postgres:5432/resumetailor`
      - `APP_ORIGIN`, `CF_ACCESS_*`, `ALLOWED_EMAILS`
      - the provider key vars
    - `extra_hosts: ["host.docker.internal:host-gateway"]`
    - `depends_on: postgres (service_healthy)`
    - `mem_limit` and `memswap_limit` of 1536m
    - every label from Global Constraints
    - `restart: unless-stopped`
  - The migrate one-off:
    `docker compose run --rm -e MIGRATE_DATABASE_URL="postgres://rt_migrate:${RT_MIGRATE_PASSWORD}@postgres:5432/resumetailor" web npm run db:migrate`.
    Document it in the README's Deploy section.

- [ ] **Step 1:** Check the port again with `docker ps --format '{{.Ports}}' | grep -c ':3020->'`.
      Expected: `0`.
- [ ] **Step 2:** Generate secrets with `openssl rand -base64 36 | tr -d '/+='`. Write `.env` (mode 600) by
      hand from `.env.example`, using a fresh value per password. Get `CF_ACCESS_AUD` after the tunnel manager
      creates the Access app.
- [ ] **Step 3:** Run `docker compose up -d --build postgres`, then the migrate one-off, then
      `docker compose up -d web`. Expected: `docker compose ps` shows both containers `healthy` within 60s.
- [ ] **Step 4: Run the backup setup** from Task 12 (with the user's permission):
  1. `age-keygen -o /root/.config/resumetailor/backup.key`, then put the recipient in `backup.env`.
  2. `ops/backup/install.sh`.
  3. `systemctl start resumetailor-backup.service resumetailor-verify.service`.

  Expected: both `backup_run` rows read `succeeded`, and `curl -s -o /dev/null -w '%{http_code}'
http://<LAN-IP>:3020/api/health` prints `200`.

- [ ] **Step 5: Run the deployment checks:**
  - `curl -s -o /dev/null -w '%{http_code}' http://<LAN-IP>:3020/api/settings/providers` prints `403`
    (direct LAN, no token).
  - Opening `https://resumetailor.<domain>` shows the Access login, and after login the Settings page.
  - Adding the host Ollama provider (`ollama`, local, `http://host.docker.internal:11434/api`) and a small
    model, then "Test connection", gives `ok: true`.
- [ ] **Step 6: Manual (user), the disaster-recovery copy and the first drill:**
  - Store the age identity line, `rclone.conf` and `RESTORE.md` in the password manager.
  - On another machine, follow `RESTORE.md` and confirm the restored app opens.
  - Run `ops/backup/record-drill.sh <date> "initial drill"`. The Backups page then shows the date.
- [ ] **Step 7: Checkpoint:** `feat(deploy): production compose, image and deploy docs`.

Phase 1 is complete when the following are all true:

- every automated test passes (`npm test`, `npm run test:backup`);
- both containers are healthy;
- the health endpoint returns 200, backed by a real off-site backup and verify;
- the LAN returns 403;
- the Ollama connection test passes;
- the drill is recorded.

Phase 2 gets its own plan after this one.
