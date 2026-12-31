import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type {
  FactPayload,
  FinalizeResponse,
  PostingAnalysis,
  Score,
  VersionResponse,
  VersionSummary,
} from '@resumetailor/shared';
import { desc, eq } from 'drizzle-orm';
import { createLocalJWKSet } from 'jose';
import { Pool } from 'pg';
import request from 'supertest';
import { APP_ORIGIN, createTestApp, makeKey, mintToken, testEnv } from '../../test/support/app.js';
import { seedModel } from '../../test/support/llm.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { testRenderTools } from '../../test/support/render-tools.js';
import { createDb } from '../db/client.js';
import { documentDraft, unitValidation } from '../db/schema/documents.js';
import { profile } from '../db/schema/facts.js';
import { aiCall } from '../db/schema/llm.js';
import {
  application,
  jobPosting,
  jobPostingRevision,
  scoringVersion,
  strengthAssessment,
} from '../db/schema/postings.js';
import { templateVersion } from '../db/schema/templates.js';
import { jobStep, workflowRun } from '../db/schema/workflow.js';
import { validateDatabase } from '../db/validate.js';
import { DraftService } from '../drafts/draft.service.js';
import { FactService } from '../facts/facts.service.js';
import { RenderBusyError } from '../render/render-pool.js';
import { RENDER_TOOLS, RenderService } from '../render/render.service.js';
import { TEMPLATE } from '../render/template-sync.js';
import { pendingChecks } from '../truth/assess.js';
import { CODE_CHECKS_VERSION } from '../truth/code-checks.js';
import { TruthService } from '../truth/truth.service.js';

const XSRF = 'A'.repeat(43);
// text of the resume that no error may repeat
const LINE = 'Wrote a sample tool';
const POSTING = 'We look for an engineer.';
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

let testDb: TestDb;
let owner: Pool;
let pg: ReturnType<typeof createDb>;
let app: INestApplication;
let srv: ReturnType<INestApplication['getHttpServer']>;
let token: string;
let facts: FactService;
let drafts: DraftService;
let truth: TruthService;
let renderer: RenderService;
let checkerRevision: string;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  owner = new Pool({ connectionString: testDb.urls.rt_migrate });
  pg = createDb(testDb.urls.rt_app);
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
  facts = app.get(FactService);
  drafts = app.get(DraftService);
  truth = app.get(TruthService);
  renderer = app.get(RenderService);
  checkerRevision = (await seedModel(pg.db, 'truth_check')).revision.id;
  await pg.db.insert(profile).values({
    contact: {
      name: 'Robin Sample',
      emails: ['robin.sample@example.org'],
      phones: [],
      addressLines: [],
      urls: [],
    },
  });
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pg?.pool.end();
  await owner?.end();
  await testDb?.stop();
});

beforeEach(async () => {
  await pg.pool.query("UPDATE fact SET status = 'retired'");
});

afterEach(() => {
  vi.restoreAllMocks();
});

const manual = { kind: 'manual' } as const;
const job = (title: string): FactPayload => ({
  kind: 'employment',
  schemaVersion: 1,
  employer: 'Example Works',
  title,
  location: null,
  period: { start: '2020', end: 'present' },
});
const did = (text: string): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text,
  use: 'free',
  action: 'wrote',
  object: 'a tool',
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
});

async function approve(payload: FactPayload, containerId: string | null) {
  const made = await facts.createFact(containerId, payload, manual);
  await facts.decide(made.revisionId, 'approved');
  return made;
}

async function revise(factId: string, payload: FactPayload): Promise<string> {
  const { revisionId } = await facts.proposeRevision(factId, payload, manual);
  await facts.decide(revisionId, 'approved');
  return revisionId;
}

async function newApplication(analysis: PostingAnalysis | null = null) {
  const [posting] = await pg.db.insert(jobPosting).values({}).returning();
  const [revision] = await pg.db
    .insert(jobPostingRevision)
    .values({ jobPostingId: posting!.id, number: 1, raw: POSTING, text: POSTING, flags: [] })
    .returning();
  const [made] = await pg.db
    .insert(application)
    .values({ jobPostingRevisionId: revision!.id, analysis })
    .returning();
  return { id: made!.id, postingRevisionId: revision!.id };
}

const draftRow = async (id: string) => {
  const [row] = await pg.db.select().from(documentDraft).where(eq(documentDraft.id, id));
  return row!;
};

// Stands for a run of the checker that found all of every unchecked unit supported
async function check(draftId: string): Promise<void> {
  const draft = await draftRow(draftId);
  const rows = await pg.db.select().from(unitValidation).where(eq(unitValidation.draftId, draftId));
  const pending = pendingChecks(draft.document, await facts.approvedFacts(), rows, new Date());
  for (const { unit, inputSha256 } of pending) {
    await pg.db.insert(unitValidation).values({
      draftId,
      unitId: unit.id,
      unitRevision: unit.revision,
      codeResults: [],
      verifierClaims: {
        inputSha256,
        claims: [
          {
            text: unit.text,
            status: 'supported',
            factRevisionIds: unit.supportingFactRevisionIds,
            unknownFact: false,
            explanation: 'The facts say so.',
          },
        ],
      },
      validatorVersions: {
        codeChecks: CODE_CHECKS_VERSION,
        prompt: 1,
        modelConfigRevisionId: checkerRevision,
      },
    });
  }
}

async function approveAll(draftId: string): Promise<void> {
  await check(draftId);
  await truth.approveAll(draftId, (await draftRow(draftId)).revision);
}

// A draft of a new application with one job and these lines under it, checked and approved
async function approvedDraft(lines: string[] = [LINE], analysis: PostingAnalysis | null = null) {
  const { id: containerId } = await facts.createContainer('job', 'Example Works');
  const employment = await approve(job('Engineer'), containerId);
  const work = await approve(did(LINE), containerId);
  const made = await newApplication(analysis);
  let draft = await drafts.create(made.id);
  const entry = draft.document.sections
    .flatMap((section) => section.entries)
    .find(({ id }) => id === employment.factId)!;
  for (const text of lines) {
    draft = await drafts.addUnit(draft.id, entry.id, draft.revision, {
      kind: 'bullet',
      text,
      supportingFactRevisionIds: [work.revisionId],
    });
  }
  await approveAll(draft.id);
  const unitIds = draft.document.sections
    .flatMap((section) => section.entries)
    .flatMap((one) => one.units.map(({ id }) => id));
  return {
    draftId: draft.id,
    revision: draft.revision,
    applicationId: made.id,
    postingRevisionId: made.postingRevisionId,
    entryId: entry.id,
    unitIds,
    containerId,
    employment,
    work,
  };
}

const auth = (req: request.Test) =>
  req
    .set('cf-access-jwt-assertion', token)
    .set('Origin', APP_ORIGIN)
    .set('Cookie', `XSRF-TOKEN=${XSRF}`)
    .set('X-XSRF-TOKEN', XSRF);
const get = (path: string) => auth(request(srv).get(path));
const post = (path: string, body: object = {}) => auth(request(srv).post(path)).send(body);
const finalize = ({ draftId, revision }: { draftId: string; revision: number }) =>
  post(`/api/drafts/${draftId}/finalize`, { expectedRevision: revision });
const finalized = async (draft: { draftId: string; revision: number }) =>
  (await finalize(draft).expect(200)).body as FinalizeResponse;
const versionsOf = async (applicationId: string) =>
  (await get(`/api/applications/${applicationId}/versions`).expect(200)).body as VersionSummary[];
const version = async (id: string) =>
  (await get(`/api/versions/${id}`).expect(200)).body as VersionResponse;
// supertest reads a PDF into a Buffer only when it is told to
const pdf = (id: string) =>
  get(`/api/versions/${id}/pdf`)
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });

const stored = async (draftId: string) => {
  const { rows } = await owner.query<{ versions: number; files: number }>(
    `SELECT (SELECT count(*) FROM document_version WHERE draft_id = $1)::int AS versions,
       (SELECT count(*) FROM stored_file WHERE version_owned)::int AS files`,
    [draftId],
  );
  return rows[0]!;
};
const ownedFiles = async () => (await stored(randomUUID())).files;

// Runs `between` after the PDF is made and before anything is saved
function afterRender(between: () => Promise<unknown>): void {
  const real = renderer.renderPdf.bind(renderer);
  vi.spyOn(renderer, 'renderPdf').mockImplementationOnce(async (document) => {
    const made = await real(document);
    await between();
    return made;
  });
}

describe('finalizing', () => {
  it('is behind the access guard and the CSRF check, as every version is', async () => {
    const id = randomUUID();
    await request(srv).post(`/api/drafts/${id}/finalize`).expect(403);
    await request(srv)
      .post(`/api/drafts/${id}/finalize`)
      .set('cf-access-jwt-assertion', token)
      .expect(403);
    await request(srv).get(`/api/applications/${id}/versions`).expect(403);
    await request(srv).get(`/api/versions/${id}`).expect(403);
    await request(srv).get(`/api/versions/${id}/pdf`).expect(403);
  });

  it('refuses ids that are none and a body without a revision', async () => {
    const id = randomUUID();
    await post('/api/drafts/1/finalize', { expectedRevision: 1 }).expect(400);
    await post(`/api/drafts/${id}/finalize`).expect(400);
    await post(`/api/drafts/${id}/finalize`, { expectedRevision: 1 }).expect(404);
    await get('/api/applications/1/versions').expect(400);
    await get(`/api/applications/${id}/versions`).expect(404);
    await get('/api/versions/1').expect(400);
    await get(`/api/versions/${id}`).expect(404);
    await get('/api/versions/1/pdf').expect(400);
    await get(`/api/versions/${id}/pdf`).expect(404);
  });

  it('keeps nothing of a form answer but the score and its eligibility', async () => {
    const term = 'Valid driver’s license';
    const itemId = randomUUID();
    const analysis: PostingAnalysis = {
      title: 'Driver',
      company: 'Sample Co',
      dropped: [],
      groups: [
        {
          id: randomUUID(),
          mode: 'all_of',
          sorted: { place: 'form', by: 'user' },
          items: [
            {
              id: itemId,
              kind: 'eligibility',
              term,
              importance: 'required',
              hard: true,
              minYears: null,
              sourceQuotes: [term],
            },
          ],
        },
      ],
    };
    const draft = await approvedDraft([LINE], analysis);
    const [weights] = await pg.db
      .select()
      .from(scoringVersion)
      .orderBy(desc(scoringVersion.number))
      .limit(1);
    // as the run of the analysis leaves it
    await pg.db.insert(strengthAssessment).values({
      applicationId: draft.applicationId,
      number: 1,
      source: 'analysis',
      fromModel: [],
      items: [],
      score: {
        eligibility: 'unconfirmed',
        fit: null,
        completeness: 0,
        lowConfidence: true,
        rankingScore: 0,
        state: 'eligibility_only',
        unknownCount: 0,
      },
      scoringVersionId: weights!.id,
    });
    await auth(
      request(srv).put(`/api/applications/${draft.applicationId}/items/${itemId}/form-answer`),
    )
      .send({ answer: true })
      .expect(204);

    const one = await version((await finalized(draft)).versionId);
    expect(one.score!.score.eligibility).toBe('eligible');
    expect(one.analysis!.analysis).toEqual(analysis);
    const [row] = (
      await owner.query<Record<string, unknown>>('SELECT * FROM document_version WHERE id = $1', [
        one.id,
      ])
    ).rows;
    const kept = JSON.stringify([one, row]);
    const [saved] = (await owner.query<{ key: string }>('SELECT key FROM form_answer')).rows;
    expect(saved!.key).toBe('drivers_license');
    expect(kept).not.toContain(saved!.key);
    expect(kept).not.toContain('application form');
    expect(one.evidence.units.flatMap(({ facts: shown }) => shown)).toEqual([
      expect.objectContaining({ revisionId: draft.work.revisionId }),
    ]);
    await pg.pool.query('DELETE FROM form_answer');
  });

  it('stores an approved draft as a PDF with everything that it rests on', async () => {
    const analysis: PostingAnalysis = {
      title: 'Engineer',
      company: 'Sample Co',
      groups: [],
      dropped: [],
    };
    const draft = await approvedDraft([LINE], analysis);
    const score: Score = {
      eligibility: 'eligible',
      fit: null,
      completeness: 0,
      lowConfidence: true,
      rankingScore: 0,
      state: 'no_requirements',
      unknownCount: 0,
    };
    const [weights] = await pg.db
      .select()
      .from(scoringVersion)
      .orderBy(desc(scoringVersion.number))
      .limit(1);
    // the latest calculation counts
    for (const [number, unknownCount] of [
      [1, 5],
      [2, 0],
    ]) {
      await pg.db.insert(strengthAssessment).values({
        applicationId: draft.applicationId,
        number: number!,
        source: 'analysis',
        fromModel: [],
        items: [],
        score: { ...score, unknownCount: unknownCount! },
        scoringVersionId: weights!.id,
      });
    }

    const made = await finalized(draft);
    expect(made).toEqual({ versionId: expect.any(String), number: 1, warnings: [] });
    expect(await versionsOf(draft.applicationId)).toEqual([
      {
        id: made.versionId,
        number: 1,
        createdAt: expect.any(String),
        pageCount: 1,
        draftRevision: draft.revision,
        factsChanged: false,
      },
    ]);

    const one = await version(made.versionId);
    // it holds personal data, as the list of the versions does
    for (const path of [
      `/api/versions/${made.versionId}`,
      `/api/applications/${draft.applicationId}/versions`,
    ]) {
      expect((await get(path).expect(200)).headers['cache-control']).toBe('no-store');
    }
    const current = await draftRow(draft.draftId);
    expect(one).toMatchObject({
      applicationId: draft.applicationId,
      draftRevision: draft.revision,
      document: current.document,
      postingRevisionId: draft.postingRevisionId,
      postingTextSha256: sha(POSTING),
      analysis: { schemaVersion: 1, analysis },
      score: { schemaVersion: 1, score },
      scoringVersionId: weights!.id,
      rendererVersion: 'typst 0.15.1',
      factsChanged: false,
    });
    expect(one.evidence).toEqual({
      schemaVersion: 1,
      entries: [
        {
          entryId: draft.entryId,
          facts: [
            {
              factId: draft.employment.factId,
              revisionId: draft.employment.revisionId,
              containerId: draft.containerId,
              payload: job('Engineer'),
            },
          ],
        },
      ],
      units: [
        {
          unitId: draft.unitIds[0],
          facts: [
            {
              factId: draft.work.factId,
              revisionId: draft.work.revisionId,
              containerId: draft.containerId,
              payload: did(LINE),
            },
          ],
        },
      ],
    });
    expect(one.validation.units).toEqual([
      {
        unitId: draft.unitIds[0],
        unitRevision: 1,
        codeResults: [],
        claims: [expect.objectContaining({ text: LINE, status: 'supported', flagged: false })],
        validatorVersions: {
          codeChecks: CODE_CHECKS_VERSION,
          prompt: 1,
          modelConfigRevisionId: checkerRevision,
        },
        approvedAt: expect.any(String),
      },
    ]);
    const template = await owner.query<{ id: string }>(
      "SELECT id FROM template_version WHERE name = 'resume' AND number = 2",
    );
    expect(one.templateVersionId).toBe(template.rows[0]!.id);

    const file = await pdf(made.versionId).expect(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toBe(
      `attachment; filename="Robin_Sample_Resume.pdf"; filename*=UTF-8''Robin_Sample_Resume.pdf`,
    );
    expect(file.headers['cache-control']).toBe('no-store');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    const bytes = file.body as Buffer;
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const { rows } = await owner.query(
      `SELECT kind, mime, sha256, size, page_count, version_owned FROM stored_file f
       JOIN document_version v ON v.file_id = f.id WHERE v.id = $1`,
      [made.versionId],
    );
    expect(rows).toEqual([
      {
        kind: 'version_pdf',
        mime: 'application/pdf',
        sha256: sha(bytes),
        size: bytes.length,
        page_count: 1,
        version_owned: true,
      },
    ]);
  });

  it('writes rows that the restore check reads back', async () => {
    const draft = await approvedDraft();
    await finalized(draft);

    expect(await validateDatabase(testDb.urls.rt_backup)).toMatchObject({
      ok: true,
      tableErrors: [],
    });
  });

  it('records the models that wrote and checked the text', async () => {
    const draft = await approvedDraft();
    const writer = (await seedModel(pg.db, 'tailor_entry')).revision.id;
    const other = (await seedModel(pg.db, 'tailor_entry')).revision.id;
    const tasks: Record<string, string> = { tailor: 'tailor_entry', analyze: 'posting_analysis' };
    const call = async (
      kind: string,
      subjectId: string,
      status: 'succeeded' | 'failed',
      outcome: 'succeeded' | 'cached' | 'failed',
      modelConfigRevisionId: string,
      step: 'done' | 'failed' = 'done',
      name = kind === 'analyze' ? 'posting_analysis' : 'entry:x',
      task = tasks[kind]!,
    ) => {
      const [run] = await pg.db.insert(workflowRun).values({ kind, subjectId, status }).returning();
      const [made] = await pg.db
        .insert(jobStep)
        .values({ workflowRunId: run!.id, idx: 0, name, status: step })
        .returning();
      await pg.db.insert(aiCall).values({
        jobStepId: made!.id,
        taskName: task,
        modelConfigRevisionId,
        attempt: 1,
        outcome,
      });
    };
    const reader = (await seedModel(pg.db, 'posting_analysis')).revision.id;
    // the step that read the posting saved the analysis, though the run failed after it
    await call('analyze', draft.applicationId, 'failed', 'succeeded', reader);
    await call('analyze', draft.applicationId, 'failed', 'succeeded', other, 'failed');
    // as is where the requirements belong, which is saved as soon as they are sorted
    await call(
      'analyze',
      draft.applicationId,
      'failed',
      'succeeded',
      reader,
      'done',
      'requirement_sorting',
      'requirement_sorting',
    );
    // what was compared is saved by the last step only
    await call(
      'analyze',
      draft.applicationId,
      'failed',
      'succeeded',
      other,
      'done',
      'fit_assessment',
    );
    await call('tailor', draft.applicationId, 'succeeded', 'succeeded', writer);
    await call('tailor', draft.applicationId, 'succeeded', 'cached', writer);
    // none of these wrote anything of this draft
    await call('tailor', draft.applicationId, 'succeeded', 'failed', other);
    await call('tailor', draft.applicationId, 'failed', 'succeeded', other);
    await call('tailor', randomUUID(), 'succeeded', 'succeeded', other);

    const one = await version((await finalized(draft)).versionId);

    expect(one.models).toEqual({
      schemaVersion: 1,
      calls: [
        { taskName: 'posting_analysis', modelConfigRevisionId: reader },
        { taskName: 'requirement_sorting', modelConfigRevisionId: reader },
        { taskName: 'tailor_entry', modelConfigRevisionId: writer },
        { taskName: 'truth_check', modelConfigRevisionId: checkerRevision },
      ],
    });
  });

  it('keeps a fact that cleared a flag in the evidence', async () => {
    const draft = await approvedDraft();
    const backing = await approve(did('Built a second sample tool'), draft.containerId);
    const [row] = await pg.db
      .select()
      .from(unitValidation)
      .where(eq(unitValidation.draftId, draft.draftId));
    await pg.db
      .update(unitValidation)
      .set({
        approvedAt: null,
        verifierClaims: {
          ...row!.verifierClaims!,
          claims: [{ ...row!.verifierClaims!.claims[0]!, status: 'unsupported' }],
        },
      })
      .where(eq(unitValidation.draftId, draft.draftId));
    const refused = await finalize(draft).expect(422);
    expect(refused.body.open).toEqual([
      { entryId: draft.entryId, unitId: draft.unitIds[0], codes: ['claim_flagged'] },
    ]);
    expect(JSON.stringify(refused.body)).not.toContain(LINE);

    await truth.clearFlag(draft.draftId, draft.unitIds[0]!, 1, 0, LINE, backing.revisionId);
    // a cleared flag alone approves nothing
    await finalize(draft).expect(422);
    await truth.approve(draft.draftId, draft.unitIds[0]!, 1);

    const one = await version((await finalized(draft)).versionId);
    expect(one.evidence.units[0]!.facts.map(({ revisionId }) => revisionId)).toEqual([
      draft.work.revisionId,
      backing.revisionId,
    ]);
    expect(one.validation.units[0]!.claims[0]).toMatchObject({
      flagged: false,
      clearedBy: { factRevisionId: backing.revisionId, metricId: null },
    });

    // the fact that cleared it is revised, so the flag is open again, and is cleared with another
    await revise(backing.factId, did('Built a second sample tool again'));
    await finalize(draft).expect(422);
    const better = await approve(did('Built a third sample tool'), draft.containerId);
    await truth.clearFlag(draft.draftId, draft.unitIds[0]!, 1, 0, LINE, better.revisionId);
    await truth.approve(draft.draftId, draft.unitIds[0]!, 1);

    const two = await finalized(draft);
    expect(two.number).toBe(2);
    expect((await version(two.versionId)).evidence.units[0]!.facts[1]!.revisionId).toBe(
      better.revisionId,
    );
  });

  it('refuses a draft with a unit that is not approved', async () => {
    const draft = await approvedDraft();
    await pg.db
      .update(unitValidation)
      .set({ approvedAt: null })
      .where(eq(unitValidation.draftId, draft.draftId));

    const refused = await finalize(draft).expect(422);

    expect(refused.body).toEqual({
      statusCode: 422,
      message: 'This resume is not ready to be finalized. Approve every text and fix what differs.',
      open: [{ entryId: draft.entryId, unitId: draft.unitIds[0], codes: ['not_approved'] }],
    });
    expect((await stored(draft.draftId)).versions).toBe(0);
  });

  it('refuses a draft with a heading that differs from the record', async () => {
    const draft = await approvedDraft();
    await revise(draft.employment.factId, job('Lead engineer'));

    const refused = await finalize(draft).expect(422);

    expect(refused.body.open).toContainEqual({
      entryId: draft.entryId,
      unitId: null,
      codes: ['name_mismatch'],
    });
  });

  it('refuses a resume without any text', async () => {
    const draft = await approvedDraft([]);
    const refused = await finalize(draft).expect(422);
    expect(refused.body.message).toBe('This resume has no text yet.');
  });

  it('refuses a draft that was changed since it was opened', async () => {
    const draft = await approvedDraft();
    await finalize({ ...draft, revision: draft.revision - 1 }).expect(409);
    expect((await stored(draft.draftId)).versions).toBe(0);
  });

  it('refuses a resume that does not fit its page target, and says which lines do not', async () => {
    const lines = Array.from({ length: 12 }, () => `${LINE} and ${'wrote a tool '.repeat(70)}`);
    const draft = await approvedDraft(lines);
    const before = await ownedFiles();

    const refused = await finalize(draft).expect(422);

    expect(refused.body.message).toMatch(/^The resume has 2 pages and has to fit on 1\./);
    expect(refused.body.overflow.unitIds.length).toBeGreaterThan(0);
    expect(draft.unitIds).toEqual(expect.arrayContaining(refused.body.overflow.unitIds));
    expect(await ownedFiles()).toBe(before);

    const two = await drafts.setPageTarget(draft.draftId, draft.revision, 2);
    const made = await finalized({ draftId: draft.draftId, revision: two.revision });
    expect((await versionsOf(draft.applicationId))[0]).toMatchObject({
      id: made.versionId,
      pageCount: 2,
    });
  });

  it('refuses a PDF that does not read back, and says what is missing', async () => {
    const draft = await approvedDraft();
    const report = {
      ok: false,
      missing: [draft.unitIds[0]!],
      outOfOrder: [],
      noHeadings: [],
      contactFound: true,
    };
    const read = vi.spyOn(renderer, 'checkExtraction').mockResolvedValueOnce(report);

    const refused = await finalize(draft).expect(422);

    expect(read).toHaveBeenCalled();
    expect(refused.body).toEqual({
      statusCode: 422,
      message: 'The text of the PDF does not read back as it was written.',
      extraction: report,
    });
    expect((await stored(draft.draftId)).versions).toBe(0);
  });

  it('leaves nothing behind when the render fails, and passes on nothing of the error', async () => {
    const draft = await approvedDraft();
    const before = await ownedFiles();
    const render = vi.spyOn(renderer, 'renderPdf').mockRejectedValueOnce(new Error(LINE));

    const failed = await finalize(draft).expect(500);
    expect(failed.body.message).toBe('The resume could not be rendered');
    render.mockRejectedValueOnce(new RenderBusyError());
    await finalize(draft).expect(503);
    vi.spyOn(renderer, 'checkExtraction').mockRejectedValueOnce(new Error(LINE));
    const unread = await finalize(draft).expect(500);

    expect(JSON.stringify([failed.body, unread.body])).not.toContain(LINE);
    expect((await stored(draft.draftId)).versions).toBe(0);
    expect(await ownedFiles()).toBe(before);
  });

  it('refuses when a fact is retired while the PDF is made', async () => {
    const draft = await approvedDraft();
    const before = await ownedFiles();
    afterRender(() => facts.retire(draft.work.factId));

    const refused = await finalize(draft).expect(422);

    expect(refused.body.open).toEqual([expect.objectContaining({ unitId: draft.unitIds[0] })]);
    expect((await stored(draft.draftId)).versions).toBe(0);
    expect(await ownedFiles()).toBe(before);
  });

  it('refuses when the draft is edited while the PDF is made', async () => {
    const draft = await approvedDraft();
    const before = await ownedFiles();
    afterRender(async () => {
      await drafts.setPageTarget(draft.draftId, draft.revision, 2);
    });

    await finalize(draft).expect(409);

    expect((await stored(draft.draftId)).versions).toBe(0);
    expect(await ownedFiles()).toBe(before);
  });

  it('gives the version there is for a revision that was finalized before', async () => {
    const draft = await approvedDraft();
    const made = await finalized(draft);
    const before = await ownedFiles();
    const render = vi.spyOn(renderer, 'renderPdf');

    expect(await finalized(draft)).toEqual(made);

    expect(render).not.toHaveBeenCalled();
    expect((await stored(draft.draftId)).versions).toBe(1);
    expect(await ownedFiles()).toBe(before);
  });

  it('makes a new version of an unchanged draft when what it rests on changed', async () => {
    const draft = await approvedDraft();
    const first = await finalized(draft);
    const was = await version(first.versionId);
    // the heading says the same, and no unit cites the job: the draft stays as it is
    const moved = { ...job('Engineer'), location: 'Sampletown' } as FactPayload;
    const revisionId = await revise(draft.employment.factId, moved);

    const second = await finalized(draft);

    expect(second.number).toBe(2);
    const now = await version(second.versionId);
    expect(now).toMatchObject({ draftRevision: draft.revision, factsChanged: false });
    expect(now.evidence.entries[0]!.facts[0]).toMatchObject({ revisionId, payload: moved });
    expect(await version(first.versionId)).toEqual({ ...was, factsChanged: true });
    expect(await finalized(draft)).toEqual(second);
    expect((await stored(draft.draftId)).versions).toBe(2);
  });

  it('makes a new version when anything else that a version records changed', async () => {
    const draft = await approvedDraft();
    const numbered = async () => (await finalized(draft)).number;
    expect(await numbered()).toBe(1);

    const analysis: PostingAnalysis = { title: null, company: null, groups: [], dropped: [] };
    await pg.db
      .update(application)
      .set({ analysis })
      .where(eq(application.id, draft.applicationId));
    expect(await numbered()).toBe(2);

    const [weights] = await pg.db.select().from(scoringVersion).limit(1);
    await pg.db.insert(strengthAssessment).values({
      applicationId: draft.applicationId,
      number: 1,
      source: 'answer',
      fromModel: [],
      items: [],
      score: {
        eligibility: 'eligible',
        fit: null,
        completeness: 0,
        lowConfidence: true,
        rankingScore: 0,
        state: 'no_requirements',
        unknownCount: 0,
      },
      scoringVersionId: weights!.id,
    });
    expect(await numbered()).toBe(3);

    // as after an upgrade of the app, whose template has another number
    const was = TEMPLATE.number;
    await pg.db
      .insert(templateVersion)
      .values({ name: TEMPLATE.name, number: 99, source: 'x', sha256: 'y', rendererVersion: 'z' });
    TEMPLATE.number = 99;
    try {
      expect(await numbered()).toBe(4);
      expect(await numbered()).toBe(4);
    } finally {
      TEMPLATE.number = was;
    }
  });

  it('gives no version that there is while something of the draft is open', async () => {
    const draft = await approvedDraft();
    await finalized(draft);
    await facts.retire(draft.work.factId);

    await finalize(draft).expect(422);
  });

  it('makes one version of two requests at once', async () => {
    const draft = await approvedDraft();
    const before = await ownedFiles();
    const real = renderer.renderPdf.bind(renderer);
    // both are past the look for a version that there is before either saves one
    let arrived = 0;
    let release: () => void;
    const both = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(renderer, 'renderPdf').mockImplementation(async (document) => {
      if (++arrived === 2) {
        release();
      }
      await both;
      return real(document);
    });

    const [one, two] = await Promise.all([finalized(draft), finalized(draft)]);

    expect(arrived).toBe(2);
    expect(two).toEqual(one);
    expect((await stored(draft.draftId)).versions).toBe(1);
    expect(await ownedFiles()).toBe(before + 1);
  });

  it('numbers the version of a changed draft, and leaves the first as it was', async () => {
    const draft = await approvedDraft();
    const first = await finalized(draft);
    const was = await version(first.versionId);
    const bytes = (await pdf(first.versionId).expect(200)).body as Buffer;

    const edited = await drafts.updateUnit(draft.draftId, draft.unitIds[0]!, 1, {
      text: 'Wrote another sample tool',
      supportingFactRevisionIds: [draft.work.revisionId],
    });
    await approveAll(draft.draftId);
    const second = await finalized({ draftId: draft.draftId, revision: edited.revision });

    expect(second).toMatchObject({ number: 2 });
    expect((await versionsOf(draft.applicationId)).map(({ number }) => number)).toEqual([2, 1]);
    expect(await version(first.versionId)).toEqual(was);
    expect((await pdf(first.versionId).expect(200)).body).toEqual(bytes);
  });

  it('says that facts changed since a version, which stays as it was', async () => {
    const draft = await approvedDraft();
    const made = await finalized(draft);
    const was = await version(made.versionId);
    const bytes = (await pdf(made.versionId).expect(200)).body as Buffer;

    await revise(draft.work.factId, did('Wrote a sample tool twice'));

    expect((await versionsOf(draft.applicationId))[0]!.factsChanged).toBe(true);
    expect(await version(made.versionId)).toEqual({ ...was, factsChanged: true });
    expect((await pdf(made.versionId).expect(200)).body).toEqual(bytes);
  });

  it('says that facts changed when the fact of a heading is retired', async () => {
    const draft = await approvedDraft();
    const made = await finalized(draft);

    await facts.retire(draft.employment.factId);

    expect((await version(made.versionId)).factsChanged).toBe(true);
  });

  it('warns of suggestions that are still open', async () => {
    const draft = await approvedDraft();
    // made for a revision that the unit does not have, so it is only offered
    await drafts.applyAiUnit(draft.draftId, draft.unitIds[0]!, 7, {
      text: 'Wrote one sample tool',
      supportingFactRevisionIds: [draft.work.revisionId],
    });

    const made = await finalized(draft);

    expect(made.warnings).toEqual(['1 open suggestion is not part of this version.']);
    expect(await finalized(draft)).toEqual(made);
  });

  it('warns of contact details that changed since the heading was written', async () => {
    const draft = await approvedDraft();
    const [was] = await pg.db.select().from(profile);
    await pg.db.update(profile).set({ contact: { ...was!.contact, phones: ['555 0100'] } });
    try {
      expect((await finalized(draft)).warnings).toEqual([
        'Your contact details changed after this heading was written. Refresh the headings to use them.',
      ]);
    } finally {
      await pg.db.update(profile).set({ contact: was!.contact });
    }
  });

  it('sends no bytes of a file that is not as it was stored', async () => {
    const draft = await approvedDraft();
    const made = await finalized(draft);
    // as a damaged disk would: the trigger that guards the row is off while it is changed
    await owner.query('ALTER TABLE stored_file DISABLE TRIGGER rt_immutable');
    try {
      await owner.query(
        `UPDATE stored_file SET bytes = overlay(bytes PLACING '\\x00'::bytea FROM 1)
         WHERE id = (SELECT file_id FROM document_version WHERE id = $1)`,
        [made.versionId],
      );
    } finally {
      await owner.query('ALTER TABLE stored_file ENABLE TRIGGER rt_immutable');
    }

    const refused = await get(`/api/versions/${made.versionId}/pdf`).expect(500);

    expect(refused.body.message).toBe(
      'The stored file is damaged, so it was not sent. Restore it from a backup.',
    );
    expect(refused.headers['content-type']).toContain('application/json');
    expect(refused.headers['content-disposition']).toBeUndefined();
  });
});
