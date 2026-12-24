import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { DraftPreviewResponse, DraftResponse } from '@resumetailor/shared';
import { createLocalJWKSet } from 'jose';
import request from 'supertest';
import { APP_ORIGIN, createTestApp, makeKey, mintToken, testEnv } from '../../test/support/app.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { testRenderTools } from '../../test/support/render-tools.js';
import { createDb } from '../db/client.js';
import { profile } from '../db/schema/facts.js';
import { application, jobPosting, jobPostingRevision } from '../db/schema/postings.js';
import { FactService } from '../facts/facts.service.js';
import { RENDER_TOOLS } from '../render/render.service.js';
import { DraftService } from './draft.service.js';

const XSRF = 'A'.repeat(43);

let testDb: TestDb;
let appDb: ReturnType<typeof createDb>;
let app: INestApplication;
let srv: ReturnType<INestApplication['getHttpServer']>;
let token: string;
let applicationId: string;
let factRevisionId: string;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  appDb = createDb(testDb.urls.rt_app);
  const key = await makeKey('kid-1');
  token = await mintToken(key);
  app = await createTestApp(
    testEnv({ DATABASE_URL: testDb.urls.rt_app }),
    createLocalJWKSet({ keys: [key.publicJwk] }),
    {
      database: true,
      configure: (builder) => builder.overrideProvider(RENDER_TOOLS).useValue(testRenderTools()),
    },
  );
  srv = app.getHttpServer();

  const facts = new FactService(appDb.db);
  const { id: containerId } = await facts.createContainer('job', 'Example Works');
  const employment = await facts.createFact(
    containerId,
    {
      kind: 'employment',
      schemaVersion: 1,
      employer: 'Example Works',
      title: 'Engineer',
      location: null,
      period: { start: '2020', end: 'present' },
    },
    { kind: 'manual' },
  );
  await facts.decide(employment.revisionId, 'approved');
  const claim = await facts.createFact(
    null,
    { kind: 'skill_claim', schemaVersion: 1, skill: 'Go', detail: null },
    { kind: 'manual' },
  );
  await facts.decide(claim.revisionId, 'approved');
  factRevisionId = claim.revisionId;
  await appDb.db.insert(profile).values({
    contact: { name: 'Alex Example', emails: [], phones: [], addressLines: [], urls: [] },
  });
  const [posting] = await appDb.db.insert(jobPosting).values({}).returning();
  const [revision] = await appDb.db
    .insert(jobPostingRevision)
    .values({ jobPostingId: posting!.id, number: 1, raw: 'x', text: 'x', flags: [] })
    .returning();
  const [made] = await appDb.db
    .insert(application)
    .values({ jobPostingRevisionId: revision!.id })
    .returning();
  applicationId = made!.id;
}, 240_000);

afterAll(async () => {
  await app?.close();
  await appDb?.pool.end();
  await testDb?.stop();
});

const auth = (req: request.Test) =>
  req
    .set('cf-access-jwt-assertion', token)
    .set('Origin', APP_ORIGIN)
    .set('Cookie', `XSRF-TOKEN=${XSRF}`)
    .set('X-XSRF-TOKEN', XSRF);

const get = (path: string) => auth(request(srv).get(path));
const post = (path: string, body: object = {}) => auth(request(srv).post(path)).send(body);
const put = (path: string, body: object) => auth(request(srv).put(path)).send(body);
const patch = (path: string, body: object) => auth(request(srv).patch(path)).send(body);
const draftOf = (res: request.Response) => res.body as DraftResponse;
const units = (draft: DraftResponse) =>
  draft.document.sections.flatMap((s) => s.entries).flatMap((entry) => entry.units);

describe('drafts', () => {
  it('are behind the access guard and the CSRF check', async () => {
    const path = `/api/applications/${applicationId}/draft`;
    await request(srv).get(path).expect(403);
    await request(srv).post(path).set('cf-access-jwt-assertion', token).expect(403);
  });

  it('refuse ids that are none and bodies that say too little', async () => {
    await get('/api/applications/1/draft').expect(400);
    await get(`/api/applications/${applicationId}/draft`).expect(404);
    const id = randomUUID();
    await patch(`/api/drafts/${id}/units/1`, {}).expect(400);
    await patch(`/api/drafts/${id}/units/${id}`, { text: 'x' }).expect(400);
    await post(`/api/drafts/${id}/entries/${id}/units`, { expectedRevision: 1 }).expect(400);
    await post(`/api/drafts/${id}/units/${id}/remove`).expect(400);
    await post(`/api/drafts/${id}/units/${id}/move`, { expectedRevision: 1 }).expect(400);
    await put(`/api/drafts/${id}/section-order`, { expectedRevision: 1 }).expect(400);
    await put(`/api/drafts/${id}/page-target`, { expectedRevision: 1, pageTarget: 3 }).expect(400);
    await post(`/api/drafts/${id}/refresh-headings`).expect(400);
    await post(`/api/draft-suggestions/${id}/accept`).expect(400);
    await post(`/api/draft-suggestions/1/discard`).expect(400);
    await post(`/api/drafts/${id}/entries/${id}/remove`).expect(400);
    await post(`/api/drafts/${id}/entries/1/restore`, { expectedRevision: 1 }).expect(400);
  });

  it('refuse a preview of a draft that there is none of', async () => {
    const path = `/api/drafts/${randomUUID()}/preview`;
    await request(srv).get(path).expect(403);
    await get(path).expect(404);
    await get('/api/drafts/1/preview').expect(400);
  });

  it('are made, edited and read', async () => {
    let draft = draftOf(await post(`/api/applications/${applicationId}/draft`).expect(201));
    await post(`/api/applications/${applicationId}/draft`).expect(409);
    const base = `/api/drafts/${draft.id}`;
    const entryId = draft.document.sections[0]!.entries[0]!.id;
    const evidence = { supportingFactRevisionIds: [factRevisionId] };
    for (const text of ['one', 'two']) {
      draft = draftOf(
        await post(`${base}/entries/${entryId}/units`, {
          expectedRevision: draft.revision,
          kind: 'bullet',
          text,
          ...evidence,
        }).expect(201),
      );
    }
    const [one, two] = units(draft);

    const edit = { expectedRevision: 1, text: 'Wrote Go', ...evidence };
    draft = draftOf(await patch(`${base}/units/${one!.id}`, edit).expect(200));
    expect(units(draft)[0]).toMatchObject({ text: 'Wrote Go', revision: 2 });
    await patch(`${base}/units/${one!.id}`, edit).expect(409);

    draft = draftOf(
      await post(`${base}/units/${two!.id}/move`, {
        expectedRevision: draft.revision,
        position: 0,
      }).expect(200),
    );
    expect(units(draft).map((unit) => unit.id)).toEqual([two!.id, one!.id]);
    draft = draftOf(
      await post(`${base}/units/${two!.id}/remove`, {
        expectedRevision: draft.revision,
      }).expect(200),
    );
    expect(units(draft)).toHaveLength(1);

    const sectionIds = draft.document.sections.map((s) => s.id).reverse();
    draft = draftOf(
      await put(`${base}/section-order`, {
        expectedRevision: draft.revision,
        sectionIds,
      }).expect(200),
    );
    expect(draft.document.sections.map((s) => s.id)).toEqual(sectionIds);
    draft = draftOf(
      await put(`${base}/page-target`, {
        expectedRevision: draft.revision,
        pageTarget: 2,
      }).expect(200),
    );
    expect(draft.document.pageTarget).toBe(2);
    const at = { expectedRevision: draft.revision };
    expect(draftOf(await post(`${base}/refresh-headings`, at).expect(200))).toEqual(draft);
    await post(`${base}/refresh-headings`, { expectedRevision: 1 }).expect(409);

    // a model's text that came too late, for each of the two answers
    const service = app.get(DraftService);
    for (const text of ['Wrote more Go', 'Wrote less Go']) {
      await service.applyAiUnit(draft.id, one!.id, 1, { text, ...evidence });
    }
    const read = draftOf(await get(`/api/applications/${applicationId}/draft`).expect(200));
    expect(read.checks[one!.id]).toEqual([]);
    const [first, second] = read.suggestions;
    draft = draftOf(await post(`/api/draft-suggestions/${first!.id}/discard`).expect(200));
    expect(draft.suggestions).toEqual([second]);
    draft = draftOf(
      await post(`/api/draft-suggestions/${second!.id}/accept`, { expectedRevision: 2 }).expect(
        200,
      ),
    );
    expect(units(draft)[0]).toMatchObject({ text: 'Wrote less Go', revision: 3 });
    expect(draft.suggestions).toEqual([]);

    const entry = `${base}/entries/${entryId}`;
    draft = draftOf(
      await post(`${entry}/remove`, { expectedRevision: draft.revision }).expect(200),
    );
    expect(draft.document.removedEntries).toEqual([entryId]);
    draft = draftOf(
      await post(`${entry}/restore`, { expectedRevision: draft.revision }).expect(200),
    );
    expect(draft.document.removedEntries).toEqual([]);

    const preview = await get(`${base}/preview`).expect(200);
    expect(preview.headers['cache-control']).toBe('no-store');
    const { pages, ...rest } = preview.body as DraftPreviewResponse;
    expect(rest).toEqual({ revision: draft.revision, pageCount: 1, overflow: null });
    expect(pages).toEqual([expect.stringMatching(/^<svg /)]);
  });
});
