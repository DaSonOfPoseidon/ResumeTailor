import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import {
  type DoubleFact,
  type DoublesResponse,
  type DraftResponse,
  type FactPayload,
  type FactsResponse,
  type FactSource,
  MAX_ENTRY_UNITS,
  type MergeDoublesResponse,
  type RunResponse,
} from '@resumetailor/shared';
import { MockLanguageModelV4 } from 'ai/test';
import { createLocalJWKSet } from 'jose';
import request from 'supertest';
import { APP_ORIGIN, createTestApp, makeKey, mintToken, testEnv } from '../../test/support/app.js';
import { seedModel, textReply } from '../../test/support/llm.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb } from '../db/client.js';
import { unitValidation } from '../db/schema/documents.js';
import { profile } from '../db/schema/facts.js';
import { application, jobPosting, jobPostingRevision } from '../db/schema/postings.js';
import { DraftService } from '../drafts/draft.service.js';
import { FactService } from '../facts/facts.service.js';
import { LlmService } from '../llm/llm.module.js';
import { runTask } from '../llm/run-task.js';

const XSRF = 'A'.repeat(43);
const TASK = 'find_doubles';
const manual = { kind: 'manual' } as const;
// two resumes that were imported
const imports = [0, 1].map((): FactSource => ({
  kind: 'imported',
  fileId: randomUUID(),
  runId: randomUUID(),
}));
const [resume, profilePdf] = imports as [FactSource, FactSource];

type Kind<K extends FactPayload['kind']> = Extract<FactPayload, { kind: K }>;
const job = (fields: Partial<Kind<'employment'>> = {}): FactPayload => ({
  kind: 'employment',
  schemaVersion: 1,
  employer: 'Example Works',
  title: 'Engineer',
  location: null,
  period: { start: '2020', end: 'present' },
  ...fields,
});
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
const skillOf = (skill: string, detail: string | null = null): FactPayload => ({
  kind: 'skill_claim',
  schemaVersion: 1,
  skill,
  detail,
});

let testDb: TestDb;
let pg: ReturnType<typeof createDb>;
let app: INestApplication;
let srv: ReturnType<INestApplication['getHttpServer']>;
let facts: FactService;
let drafts: DraftService;
let token: string;
// one mock per provider, by its locality
let local: MockLanguageModelV4;
let external: MockLanguageModelV4;

// the lines of a call, by their list
function listsOf(options: unknown): [string[], string[]] {
  const sent = JSON.stringify(options);
  return ['first', 'second'].map((tag) =>
    new RegExp(`<${tag}>\\\\n(.*?)\\\\n</${tag}>`)
      .exec(sent)![1]!
      .split('\\n')
      .map((row) => row.replace(/^[AB]\d+: /, '')),
  ) as [string[], string[]];
}
type Item = { line: string; about: string; same: string };
// a local model that takes two lines for the same when `same` says so
const comparer = (same: (first: string, second: string) => boolean = () => false) =>
  new MockLanguageModelV4({
    doGenerate: async (options) => {
      const [first, second] = listsOf(options);
      const items: Item[] = second.map((line, at) => {
        const partner = first.findIndex((other) => same(other, line));
        return {
          line: `B${at + 1}`,
          about: 'sample work',
          same: partner === -1 ? 'none' : `A${partner + 1}`,
        };
      });
      return textReply(JSON.stringify({ items }));
    },
  });
const answering = (reply: unknown) =>
  new MockLanguageModelV4({ doGenerate: textReply(JSON.stringify(reply)) });
const asked = () => local.doGenerateCalls.map(listsOf);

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
  drafts = app.get(DraftService);
  await pg.db.insert(profile).values({
    contact: {
      name: 'Alex Example',
      emails: [],
      phones: [],
      addressLines: [],
      urls: [],
    },
  });
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pg?.pool.end();
  await testDb?.stop();
});

// every test starts with an empty record
beforeEach(async () => {
  local = comparer();
  external = comparer();
  await pg.pool.query("UPDATE fact SET status = 'retired'");
  await pg.pool.query('DELETE FROM ai_call_cache');
});

const anonymous = (path: string) =>
  request(srv)
    .post(`/api/${path}`)
    .set('Cookie', `XSRF-TOKEN=${XSRF}`)
    .set('X-XSRF-TOKEN', XSRF)
    .set('Origin', APP_ORIGIN);
const send = (path: string) => anonymous(path).set('cf-access-jwt-assertion', token);
const get = (path: string) =>
  request(srv).get(`/api/${path}`).set('cf-access-jwt-assertion', token);

const doubles = async () => (await get('facts/doubles').expect(200)).body as DoublesResponse;
const record = async () => (await get('facts').expect(200)).body as FactsResponse;
const factOf = async (factId: string) => (await record()).facts.find(({ id }) => id === factId)!;

const container = async (kind: 'job' | 'project' | 'school') =>
  (await facts.createContainer(kind, 'Example Works')).id;
async function pending(
  containerId: string | null,
  payload: FactPayload,
  source: FactSource = manual,
) {
  const made = await facts.createFact(containerId, payload, source);
  return { ...made, containerId };
}
async function approved(
  containerId: string | null,
  payload: FactPayload,
  source: FactSource = manual,
) {
  const made = await pending(containerId, payload, source);
  await facts.decide(made.revisionId, 'approved');
  return made;
}
// a job with its own container
const held = async (payload: FactPayload = job()) => approved(await container('job'), payload);

const idsOf = (groups: DoublesResponse['merges']) =>
  groups.map(({ keep, others }) => [keep.factId, others.map(({ factId }) => factId)]);
const mergeOf = ({ keep, others }: DoublesResponse['merges'][number]) => ({
  keepFactId: keep.factId,
  otherFactIds: others.map(({ factId }) => factId),
  basedOnRevisionIds: [keep, ...others].map(({ basedOnRevisionId }) => basedOnRevisionId),
  shownRevisionIds: [keep, ...others].map(({ shownRevisionId }) => shownRevisionId),
});
async function merge(group: DoublesResponse['merges'][number]) {
  const res = await send('facts/doubles/merge').send(mergeOf(group)).expect(201);
  return res.body as MergeDoublesResponse;
}
async function mergeAll() {
  for (const group of (await doubles()).merges) {
    await merge(group);
  }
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
async function find(): Promise<string> {
  const res = await send('facts/doubles/find').expect(201);
  return (res.body as { runId: string }).runId;
}
async function compare() {
  const run = await settled(await find());
  expect(run.status).toBe('succeeded');
}
const textOf = ({ payload }: { payload: FactPayload }) =>
  payload.kind === 'accomplishment' ? payload.text : '';
const shownPairs = async () =>
  (await doubles()).lines.map(({ first, second }) => [textOf(first), textOf(second)]);
type Keep = 'both' | 'first' | 'second';
const shownAs = ({ factId, basedOnRevisionId, shownRevisionId }: DoubleFact) => ({
  factId,
  basedOnRevisionId,
  shownRevisionId,
});
const decisionOf = ({ first, second }: DoublesResponse['lines'][number], keep: Keep) => ({
  first: shownAs(first),
  second: shownAs(second),
  keep,
});
const decide = (pair: DoublesResponse['lines'][number], keep: Keep) =>
  send('facts/doubles/lines').send(decisionOf(pair, keep));

describe('the guard', () => {
  const routes = ['facts/doubles/merge', 'facts/doubles/lines', 'facts/doubles/find'];

  it('needs a verified identity', async () => {
    await request(srv).get('/api/facts/doubles').expect(403);
    for (const path of routes) {
      await anonymous(path).expect(403);
    }
  });

  it.each(routes)('refuses %s without the XSRF token', async (path) => {
    await request(srv)
      .post(`/api/${path}`)
      .set('cf-access-jwt-assertion', token)
      .set('Origin', APP_ORIGIN)
      .send({})
      .expect(403);
  });

  it.each(['facts/doubles/merge', 'facts/doubles/lines'])(
    'refuses a request to %s that says nothing',
    async (path) => {
      await send(path).send({}).expect(400);
    },
  );
});

describe('GET /api/facts/doubles', () => {
  it('lists what is in the record twice, with the one in use kept, else the older', async () => {
    const waiting = await pending(await container('job'), job(), resume);
    const used = await held();
    const older = await pending(null, skillOf('Golang'), resume);
    const newer = await pending(null, skillOf('Go'), profilePdf);
    await held(job({ title: 'Lead Engineer' }));

    const { merges, lines, run, toCompare } = await doubles();

    expect(idsOf(merges)).toEqual([
      [used.factId, [waiting.factId]],
      [older.factId, [newer.factId]],
    ]);
    expect(merges[0]!.keep).toEqual({
      factId: used.factId,
      basedOnRevisionId: used.revisionId,
      shownRevisionId: used.revisionId,
      containerId: used.containerId,
      payload: job(),
      inUse: true,
    });
    expect({ lines, run, toCompare }).toEqual({ lines: [], run: null, toCompare: 0 });
  });

  it('leaves out what was rejected or retired', async () => {
    await held();
    const rejected = await pending(await container('job'), job());
    await facts.decide(rejected.revisionId, 'rejected');
    const retired = await held();
    await facts.retire(retired.factId);

    expect((await doubles()).merges).toEqual([]);
  });

  it('offers no merge that would move another title with it', async () => {
    const kept = await held();
    const both = await container('job');
    await approved(both, job());
    const other = await approved(both, job({ title: 'Lead Engineer' }));

    expect((await doubles()).merges).toEqual([]);

    await facts.retire(other.factId);
    expect(idsOf((await doubles()).merges)).toEqual([[kept.factId, [expect.any(String)]]]);
  });
});

describe('POST /api/facts/doubles/merge', () => {
  it('moves the lines, retires the double and proposes what only it states', async () => {
    const kept = await held(job({ period: { start: null, end: 'present' } }));
    const line = await approved(kept.containerId, did('First line'), resume);
    const other = await pending(
      await container('job'),
      job({ location: 'Springfield' }),
      profilePdf,
    );
    const moved = await approved(other.containerId, did('Second line'), profilePdf);
    const rejected = await pending(other.containerId, did('Third line'), profilePdf);
    await facts.decide(rejected.revisionId, 'rejected');
    const [group] = (await doubles()).merges;

    const { proposedRevisionId } = await merge(group!);

    const after = await record();
    const at = (id: string) => after.facts.find((one) => one.id === id)!;
    for (const id of [line.factId, moved.factId, rejected.factId, other.factId]) {
      expect(at(id).containerId).toBe(kept.containerId);
    }
    expect(after.containers.map(({ id }) => id)).not.toContain(other.containerId);
    expect(at(other.factId).status).toBe('retired');
    expect(at(kept.factId)).toMatchObject({
      status: 'active',
      current: { id: kept.revisionId },
      newest: {
        id: proposedRevisionId,
        status: 'pending',
        payload: job({ location: 'Springfield' }),
      },
    });
    expect((await doubles()).merges).toEqual([]);
  });

  it('merges three doubles at once, and keeps what a waiting revision already says', async () => {
    const kept = await held();
    await facts.proposeRevision(
      kept.factId,
      job({ title: 'engineer', location: 'Remote' }),
      manual,
    );
    const two = [
      await held(job({ location: 'Springfield' })),
      await held(job({ period: { start: '2020-03', end: null } })),
    ];
    const [group] = (await doubles()).merges;
    expect(group!.others).toHaveLength(2);

    const { proposedRevisionId } = await merge(group!);

    // nothing that the waiting revision states is overwritten, so nothing is left to add
    expect(proposedRevisionId).toBeNull();
    for (const { factId, containerId } of two) {
      expect(await factOf(factId)).toMatchObject({
        status: 'retired',
        containerId: kept.containerId,
      });
      expect((await record()).containers.map(({ id }) => id)).not.toContain(containerId);
    }
  });

  it('proposes on top of a waiting revision', async () => {
    const open = { start: null, end: 'present' };
    const kept = await held(job({ period: open }));
    await facts.proposeRevision(kept.factId, job({ period: open, location: 'Remote' }), manual);
    await held(job({ location: 'Springfield' }));
    const [group] = (await doubles()).merges;

    const { proposedRevisionId } = await merge(group!);

    expect((await factOf(kept.factId)).newest).toMatchObject({
      id: proposedRevisionId,
      number: 3,
      payload: job({ location: 'Remote' }),
    });
  });

  it('takes what a double’s waiting correction says, and not what it corrected', async () => {
    const kept = await held();
    const other = await held(job({ location: 'Springfield' }));
    await facts.proposeRevision(other.factId, job({ location: 'Shelbyville' }), manual);
    const [group] = (await doubles()).merges;

    await merge(group!);

    expect((await factOf(kept.factId)).newest.payload).toEqual(job({ location: 'Shelbyville' }));
  });

  it('merges a skill, which has no job to move', async () => {
    const kept = await approved(null, skillOf('Go'));
    const other = await approved(null, skillOf('Golang', 'since 2019'));
    const [group] = (await doubles()).merges;

    const { proposedRevisionId } = await merge(group!);

    expect(await factOf(other.factId)).toMatchObject({ status: 'retired' });
    expect((await factOf(kept.factId)).newest).toMatchObject({
      id: proposedRevisionId,
      status: 'pending',
      payload: skillOf('Go', 'since 2019'),
    });
  });

  it('refuses a second click, and a merge of what changed since it was shown', async () => {
    await held();
    await held();
    const [group] = (await doubles()).merges;
    const [first, second] = await Promise.all([
      send('facts/doubles/merge').send(mergeOf(group!)),
      send('facts/doubles/merge').send(mergeOf(group!)),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);

    const kept = await held(job({ title: 'Lead' }));
    await held(job({ title: 'Lead' }));
    const shown = (await doubles()).merges[0]!;
    await facts.proposeRevision(kept.factId, job({ title: 'Lead', location: 'Remote' }), manual);
    await send('facts/doubles/merge').send(mergeOf(shown)).expect(409);
    const fresh = (await doubles()).merges[0]!;
    await send('facts/doubles/merge')
      .send({ ...mergeOf(fresh), otherFactIds: [randomUUID()] })
      .expect(409);
    await send('facts/doubles/merge')
      .send({ ...mergeOf(fresh), otherFactIds: [] })
      .expect(409);
    expect((await doubles()).merges).toHaveLength(1);
  });
});

describe('what a merge is shown to end in', () => {
  const school = (
    fields: Partial<Kind<'education'>>,
    period: Kind<'education'>['period'],
  ): FactPayload => ({
    kind: 'education',
    schemaVersion: 1,
    institution: 'Example University',
    credential: 'Bachelor of Science',
    field: null,
    period,
    ...fields,
  });
  const open = { start: '2020', end: null };
  async function twoLines() {
    const { containerId } = await held();
    await approved(containerId, did('Same line'), resume);
    await approved(
      containerId,
      did('Same line', { method: 'by hand', skills: ['Go'] }),
      profilePdf,
    );
  }

  it.each<[string, () => Promise<unknown>]>([
    [
      'a job',
      async () => {
        await held(job({ period: open }));
        await held(job({ location: 'Springfield' }));
      },
    ],
    [
      'a school',
      async () => {
        const first = await container('school');
        await approved(first, school({}, { start: '2019', end: null }));
        const second = await container('school');
        await approved(second, school({ field: 'Math' }, { start: null, end: '2019' }));
      },
    ],
    ['a line', twoLines],
    [
      'three doubles',
      async () => {
        await held(job({ period: open }));
        await held(job({ location: 'Springfield', period: { start: null, end: null } }));
        await held(job({ period: { start: '2020', end: 'present' } }));
      },
    ],
  ])('lists for %s what the merge then proposes', async (_, make) => {
    await make();
    const [group, ...more] = (await doubles()).merges;
    expect(more).toEqual([]);

    const { proposedRevisionId } = await merge(group!);

    const { newest } = await factOf(group!.keep.factId);
    expect(newest.id).toBe(proposedRevisionId);
    expect(newest.payload).toEqual(group!.merged);
    expect(group!.merged).not.toEqual(group!.keep.payload);
  });

  it.each(['the kept one', 'the double'])(
    'refuses a merge once a rejection changed what was shown of %s',
    async (which) => {
      const kept = await held();
      const other = await held();
      const changed = which === 'the double' ? other : kept;
      const { revisionId } = await facts.proposeRevision(
        changed.factId,
        job({ location: 'Springfield' }),
        manual,
      );
      const [shown] = (await doubles()).merges;
      // no new revision: the one in use is shown again
      await facts.decide(revisionId, 'rejected');

      await send('facts/doubles/merge').send(mergeOf(shown!)).expect(409);
      expect((await factOf(other.factId)).status).toBe('active');

      await merge((await doubles()).merges[0]!);
    },
  );

  it('lists the kept one as it is where the double adds nothing', async () => {
    await held();
    await held();
    const [group] = (await doubles()).merges;

    expect(group!.merged).toEqual(group!.keep.payload);
    expect(await merge(group!)).toEqual({ proposedRevisionId: null });
  });
});

describe('a merge and an open draft', () => {
  const line = (text: string, revisionId: string) => ({
    origin: 'worded' as const,
    kind: 'bullet' as const,
    text,
    supportingFactRevisionIds: [revisionId],
  });
  async function newApplication(): Promise<string> {
    const [posting] = await pg.db.insert(jobPosting).values({}).returning();
    const [revision] = await pg.db
      .insert(jobPostingRevision)
      .values({ jobPostingId: posting!.id, number: 1, raw: 'x', text: 'x', flags: [] })
      .returning();
    const [made] = await pg.db
      .insert(application)
      .values({ jobPostingRevisionId: revision!.id })
      .returning();
    return made!.id;
  }
  // a draft with these lines under the entries of these facts
  async function draftWith(lines: [string, { revisionId: string }, string][]) {
    const applicationId = await newApplication();
    await pg.db.transaction((tx) =>
      drafts.tailor(tx, applicationId, () => {
        const written = new Map<string, ReturnType<typeof line>[]>();
        for (const [entryId, { revisionId }, text] of lines) {
          written.set(entryId, [...(written.get(entryId) ?? []), line(text, revisionId)]);
        }
        return written;
      }),
    );
    return drafts.get(applicationId);
  }
  const jobsOf = ({ document }: DraftResponse) =>
    document.sections.find(({ heading }) => heading === 'Work experience')!.entries;
  const read = ({ applicationId }: DraftResponse) => drafts.get(applicationId);

  async function twice(location: string | null = null) {
    const kept = await held();
    const one = await approved(kept.containerId, did('First line'), resume);
    const other = await held(job({ location }));
    const two = await approved(other.containerId, did('Second line'), profilePdf);
    return { kept, one, other, two };
  }

  it('puts the lines of the double under the kept job, unchecked', async () => {
    const { kept, one, other, two } = await twice();
    const draft = await draftWith([
      [kept.factId, one, 'First line'],
      [other.factId, two, 'Second line'],
    ]);
    const unitIds = jobsOf(draft).flatMap(({ units }) => units.map(({ id }) => id));
    expect(unitIds).toHaveLength(2);
    await pg.db.insert(unitValidation).values(
      unitIds.map((unitId) => ({
        draftId: draft.id,
        unitId,
        unitRevision: 1,
        codeResults: [],
        validatorVersions: { codeChecks: 1, prompt: 1, modelConfigRevisionId: randomUUID() },
      })),
    );

    await mergeAll();

    const after = await read(draft);
    expect(after.revision).toBe(draft.revision + 1);
    expect(jobsOf(after).map(({ id }) => id)).toEqual([kept.factId]);
    expect(jobsOf(after)[0]!.units.map(({ text }) => text)).toEqual(['First line', 'Second line']);
    expect(after.headingChecks).toEqual({});
    // no line stands under another job than its fact
    expect(Object.values(after.checks).flat()).toEqual([]);
    // what moved is checked and approved anew; what stayed keeps its rows
    const rows = await pg.pool.query<{ unit_id: string }>(
      'SELECT unit_id FROM unit_validation WHERE draft_id = $1',
      [draft.id],
    );
    expect(rows.rows.map(({ unit_id }) => unit_id)).toEqual([unitIds[0]]);
  });

  it('heads the double’s entry with the kept job where the draft had left that out', async () => {
    const { kept, other, two } = await twice('Springfield');
    let draft = await draftWith([[other.factId, two, 'Second line']]);
    draft = await drafts.removeEntry(draft.id, kept.factId, draft.revision);

    await mergeAll();

    const after = await read(draft);
    expect(jobsOf(after)).toMatchObject([
      {
        id: kept.factId,
        containerId: kept.containerId,
        title: 'Engineer',
        org: 'Example Works',
        dates: { start: '2020', end: 'present' },
      },
    ]);
    expect(jobsOf(after)[0]!.units.map(({ text }) => text)).toEqual(['Second line']);
    expect(after.document.removedEntries).toEqual([]);
    expect(after.headingChecks).toEqual({});
  });

  it('keeps the job left out of a draft that had left out the double', async () => {
    // the older one, which the draft doesn't know, as it was not approved when the draft was made
    const kept = await pending(await container('job'), job());
    const other = await held();
    let draft = await draftWith([]);
    draft = await drafts.removeEntry(draft.id, other.factId, draft.revision);
    await facts.decide(kept.revisionId, 'approved');

    await mergeAll();

    const after = await drafts.refreshHeadings(draft.id, (await read(draft)).revision);
    expect(jobsOf(after)).toEqual([]);
    expect(after.document.removedEntries).toContain(kept.factId);
  });

  it('leaves a draft alone that holds neither', async () => {
    const draft = await draftWith([]);
    await approved(null, skillOf('Go'));
    await approved(null, skillOf('Go'));

    await mergeAll();

    expect((await read(draft)).revision).toBe(draft.revision);
  });

  it('refuses a merge that would not fit into one entry, and changes nothing', async () => {
    const { kept, one, other, two } = await twice();
    let draft = await draftWith([[kept.factId, one, 'First line']]);
    for (let at = 0; at < MAX_ENTRY_UNITS; at += 1) {
      draft = await drafts.addUnit(draft.id, other.factId, draft.revision, {
        kind: 'bullet',
        text: `Line ${at}`,
        supportingFactRevisionIds: [two.revisionId],
      });
    }
    const [group] = (await doubles()).merges;

    const res = await send('facts/doubles/merge').send(mergeOf(group!)).expect(409);

    expect((res.body as { message: string }).message).toContain('40 texts');
    expect((await read(draft)).document).toEqual(draft.document);
    expect(await factOf(other.factId)).toMatchObject({
      status: 'active',
      containerId: other.containerId,
    });
    expect(await factOf(two.factId)).toMatchObject({ containerId: other.containerId });
  });
});

describe('lines that may say the same', () => {
  const about = (word: string) => (first: string, second: string) =>
    first.includes(word) && second.includes(word);

  async function lines() {
    await seedModel(pg.db, TASK);
    const { containerId } = await held();
    const add = (text: string, source: FactSource) => approved(containerId, did(text), source);
    return {
      containerId: containerId!,
      add,
      first: await add('Built a ticket dashboard', resume),
      second: await add('Trained new hires', resume),
      third: await add('Made a dashboard for tickets', profilePdf),
      fourth: await add('Led safety meetings', profilePdf),
    };
  }

  it('compares the lines of one source with those of another, on the user’s click', async () => {
    await lines();
    // a job whose lines all come from one place is not compared
    const own = await held(job({ title: 'Lead' }));
    await approved(own.containerId, did('Planned the dashboard'), resume);
    await approved(own.containerId, did('Built the dashboard'), resume);
    local = comparer(about('dashboard'));
    expect(await doubles()).toMatchObject({ lines: [], toCompare: 1 });
    expect(local.doGenerateCalls).toHaveLength(0);

    await compare();

    expect(asked()).toEqual([
      [
        ['Built a ticket dashboard', 'Trained new hires'],
        ['Made a dashboard for tickets', 'Led safety meetings'],
      ],
    ]);
    expect(await shownPairs()).toEqual([
      ['Built a ticket dashboard', 'Made a dashboard for tickets'],
    ]);
    expect(await doubles()).toMatchObject({ toCompare: 0, run: { status: 'succeeded' } });

    // nothing is left to compare
    await compare();
    expect(local.doGenerateCalls).toHaveLength(1);
  });

  it('remembers that both are kept', async () => {
    const { first, third } = await lines();
    local = comparer(about('dashboard'));
    await compare();
    const [pair] = (await doubles()).lines;

    await decide(pair!, 'both').expect(204);

    expect(await shownPairs()).toEqual([]);
    await decide(pair!, 'both').expect(409);
    await decide(pair!, 'first').expect(409);
    // also after one of them was changed, which has it compared again
    await facts.proposeRevision(third.factId, did('Made the ticket dashboard'), manual);
    await compare();
    expect(await shownPairs()).toEqual([]);
    for (const { factId } of [first, third]) {
      expect((await factOf(factId)).status).toBe('active');
    }
  });

  it.each([
    ['first', 0, 1],
    ['second', 1, 0],
  ] as const)('keeps the %s line and retires the other', async (keep, stays, goes) => {
    const made = await lines();
    const two = [made.first, made.third];
    local = comparer(about('dashboard'));
    await compare();
    const [pair] = (await doubles()).lines;

    await decide(pair!, keep).expect(204);

    expect((await factOf(two[stays]!.factId)).status).toBe('active');
    expect((await factOf(two[goes]!.factId)).status).toBe('retired');
    expect(await shownPairs()).toEqual([]);
    await decide(pair!, keep).expect(409);
  });

  it('refuses a decision on a line that changed since it was shown', async () => {
    const { third } = await lines();
    local = comparer(about('dashboard'));
    await compare();
    const [pair] = (await doubles()).lines;
    await facts.proposeRevision(third.factId, did('Made another dashboard'), manual);

    await decide(pair!, 'second').expect(409);

    expect((await factOf(third.factId)).status).toBe('active');
  });

  it('refuses a decision once a rejection changed which text a line shows', async () => {
    const { third } = await lines();
    local = comparer(about('dashboard'));
    await compare();
    const { revisionId } = await facts.proposeRevision(
      third.factId,
      did('Made another dashboard'),
      manual,
    );
    await compare();
    const [pair] = (await doubles()).lines;
    expect(textOf(pair!.second)).toBe('Made another dashboard');
    // no new revision: the text in use is shown again, in a pair that was compared before
    await facts.decide(revisionId, 'rejected');
    expect(await shownPairs()).toEqual([
      ['Built a ticket dashboard', 'Made a dashboard for tickets'],
    ]);

    await decide(pair!, 'first').expect(409);

    expect((await factOf(third.factId)).status).toBe('active');
  });

  it('compares a changed line again, and no other', async () => {
    const { third } = await lines();
    local = comparer(about('dashboard'));
    await compare();
    await facts.proposeRevision(third.factId, did('Wrote the dashboard'), manual);
    expect(await doubles()).toMatchObject({ lines: [], toCompare: 1 });
    local = comparer(about('dashboard'));

    await compare();

    expect(asked()).toEqual([
      [['Built a ticket dashboard', 'Trained new hires'], ['Wrote the dashboard']],
    ]);
    expect(await shownPairs()).toEqual([['Built a ticket dashboard', 'Wrote the dashboard']]);
  });

  it('compares each further source with those before it', async () => {
    const { add } = await lines();
    await add('Typed a dashboard by hand', manual);

    await compare();

    expect(asked().map(([first, second]) => [first.length, second.length])).toEqual([
      [2, 2],
      [4, 1],
    ]);
  });

  it('asks about a long list in parts', async () => {
    await seedModel(pg.db, TASK);
    const { containerId } = await held();
    for (let at = 0; at < 31; at += 1) {
      await approved(containerId, did(`Old ${at}`), resume);
    }
    for (let at = 0; at < 11; at += 1) {
      await approved(containerId, did(`New ${at}`), profilePdf);
    }

    await compare();

    expect(asked().map(([first, second]) => [first.length, second.length])).toEqual([
      [30, 10],
      [30, 1],
      [1, 10],
      [1, 1],
    ]);
  });

  it.each([
    ['a line with itself', 'B1'],
    ['a line of the same list', 'B2'],
    ['a line that isn’t there', 'A9'],
    ['no label', 'the first'],
  ])('takes no answer that names %s', async (_, same) => {
    await lines();
    local = answering({
      items: [
        { line: 'B1', about: 'x', same },
        { line: 'B9', about: 'x', same: 'A1' },
      ],
    });

    const run = await settled(await find());

    expect(run.status).toBe('failed');
    expect(run.steps[0]!.error).toMatch(/no usable answer/);
    expect(await shownPairs()).toEqual([]);
    expect((await doubles()).toCompare).toBe(1);
  });

  it('asks again about a line that the reply left out, and takes the first of two answers', async () => {
    await lines();
    const replies = [
      [
        { line: 'B1', about: 'x', same: ' a1 ' },
        { line: 'B1', about: 'x', same: 'A2' },
      ],
      [],
    ];
    local = new MockLanguageModelV4({
      doGenerate: async () => textReply(JSON.stringify({ items: replies.shift() ?? [] })),
    });

    const run = await settled(await find());

    // the second call asks about the line that had no answer, and gets none for it
    expect(run.status).toBe('succeeded');
    expect(asked().map(([, second]) => second)).toEqual([
      ['Made a dashboard for tickets', 'Led safety meetings'],
      ['Led safety meetings'],
    ]);
    expect(await shownPairs()).toEqual([
      ['Built a ticket dashboard', 'Made a dashboard for tickets'],
    ]);
    expect((await doubles()).toCompare).toBe(1);
  });

  it('shows a pair of lines only while both stand in one job', async () => {
    const { first } = await lines();
    local = comparer(about('dashboard'));
    await compare();
    await facts.retire(first.factId);

    expect(await shownPairs()).toEqual([]);
  });

  it('compares the lines of two jobs once they are merged', async () => {
    await seedModel(pg.db, TASK);
    const one = await held();
    await approved(one.containerId, did('Built a ticket dashboard'), resume);
    const two = await held();
    await approved(two.containerId, did('Made a dashboard for tickets'), profilePdf);
    expect((await doubles()).toCompare).toBe(0);

    await mergeAll();
    local = comparer(about('dashboard'));
    await compare();

    expect(await shownPairs()).toEqual([
      ['Built a ticket dashboard', 'Made a dashboard for tickets'],
    ]);
  });

  it('refuses a second comparison while one is open', async () => {
    await lines();
    local = new MockLanguageModelV4({
      doGenerate: () =>
        new Promise((resolve) => setTimeout(resolve, 2_000)).then(() => textReply('{}')),
    });
    const runId = await find();

    await send('facts/doubles/find').expect(409);

    await send(`runs/${runId}/cancel`).send({}).expect(204);
  });
});
