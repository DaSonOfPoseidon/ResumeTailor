import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ConfirmedContact, DraftResponse, FactPayload, Unit } from '@resumetailor/shared';
import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb } from '../db/client.js';
import { unitValidation } from '../db/schema/documents.js';
import { fact, profile } from '../db/schema/facts.js';
import { application, jobPosting, jobPostingRevision } from '../db/schema/postings.js';
import { FactService } from '../facts/facts.service.js';
import { DraftService } from './draft.service.js';

let testDb: TestDb;
let admin: Pool;
let pg: ReturnType<typeof createDb>;
let facts: FactService;
let drafts: DraftService;

const contact: ConfirmedContact = {
  name: 'Alex Example',
  emails: ['alex@example.com'],
  phones: [],
  addressLines: [],
  urls: [],
};

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  admin = new Pool({ connectionString: testDb.urls.superuser });
  pg = createDb(testDb.urls.rt_app);
  facts = new FactService(pg.db);
  drafts = new DraftService(pg.db, facts);
}, 240_000);

afterAll(async () => {
  await pg?.pool.end();
  await admin?.end();
  await testDb?.stop();
});

// each test sees only its own facts
beforeEach(async () => {
  await pg.db.update(fact).set({ status: 'retired' });
  await saveContact(contact);
});

const saveContact = (value: ConfirmedContact) =>
  pg.db
    .insert(profile)
    .values({ contact: value })
    .onConflictDoUpdate({ target: profile.id, set: { contact: value } });

const job = (
  title: string | null,
  employer: string | null,
  start: string | null,
  end: string | null,
): FactPayload => ({
  kind: 'employment',
  schemaVersion: 1,
  employer,
  title,
  location: null,
  period: { start, end },
});
const project = (
  name: string,
  start: string,
  end: string,
  url: string | null = null,
): FactPayload => ({
  kind: 'project',
  schemaVersion: 1,
  name,
  url,
  period: { start, end },
});
const school: FactPayload = {
  kind: 'education',
  schemaVersion: 1,
  institution: 'Sample State University',
  credential: 'Bachelor of Science',
  field: 'Physics',
  period: { start: '2008', end: '2012' },
};
const did = (text: string, use: 'free' | 'quote_only' = 'free'): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text,
  use,
  action: 'wrote',
  object: 'a tool',
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
});

const manual = { kind: 'manual' } as const;
async function approve(payload: FactPayload, containerId: string | null) {
  const made = await facts.createFact(containerId, payload, manual);
  await facts.decide(made.revisionId, 'approved');
  return { ...made, containerId };
}
const container = async (kind: 'job' | 'project' | 'school') =>
  (await facts.createContainer(kind, `a ${kind}`)).id;
const revise = async (factId: string, payload: FactPayload) => {
  const { revisionId } = await facts.proposeRevision(factId, payload, manual);
  await facts.decide(revisionId, 'approved');
  return revisionId;
};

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

const section = (draft: DraftResponse, heading: string) =>
  draft.document.sections.find((s) => s.heading === heading)!;
const entries = (draft: DraftResponse) => draft.document.sections.flatMap((s) => s.entries);
const units = (draft: DraftResponse) => entries(draft).flatMap((entry) => entry.units);
const unitOf = (draft: DraftResponse, id: string) => units(draft).find((unit) => unit.id === id)!;
const read = (draft: DraftResponse) => drafts.get(draft.applicationId);

// A draft of one job with one accomplishment, and one unit for each of the texts
async function withUnits(...texts: string[]) {
  const containerId = await container('job');
  const held = await approve(job('Engineer', 'Example Works', '2020', 'present'), containerId);
  const done = await approve(did('Wrote a sample tool'), containerId);
  let draft = await drafts.create(await newApplication());
  const entryId = section(draft, 'Work experience').entries[0]!.id;
  for (const text of texts) {
    draft = await drafts.addUnit(draft.id, entryId, draft.revision, {
      kind: 'bullet',
      text,
      supportingFactRevisionIds: [done.revisionId],
    });
  }
  return {
    draft,
    entryId,
    held,
    done,
    ids: section(draft, 'Work experience').entries[0]!.units.map((unit) => unit.id),
  };
}

const content = (text: string, revisionId: string) => ({
  text,
  supportingFactRevisionIds: [revisionId],
});

const validate = (draft: DraftResponse, unit: Unit) =>
  pg.db.insert(unitValidation).values({
    draftId: draft.id,
    unitId: unit.id,
    unitRevision: unit.revision,
    codeResults: [],
    validatorVersions: { codeChecks: 1, prompt: 1, modelConfigRevisionId: randomUUID() },
    approvedAt: new Date(),
  });
const validations = async (draft: DraftResponse) =>
  (await pg.db.select().from(unitValidation).where(eq(unitValidation.draftId, draft.id))).map(
    ({ unitId }) => unitId,
  );

// Holds the draft's row while `start` runs, so its calls are all under way at once when it is let go
async function together<T>(draftId: string, start: () => Promise<T>[]) {
  const holder = await admin.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM document_draft WHERE id = $1 FOR UPDATE', [draftId]);
    const calls = start();
    const settled = Promise.allSettled(calls);
    await vi.waitFor(
      async () => {
        const { rows } = await admin.query<{ waiting: number }>(
          "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock'",
        );
        expect(rows[0]!.waiting).toBe(calls.length);
      },
      { timeout: 10_000, interval: 50 },
    );
    await holder.query('COMMIT');
    return await settled;
  } finally {
    // closed, not returned: a failed wait must not leave the row locked
    holder.release(true);
  }
}

describe('create', () => {
  it('builds the headings from the approved facts, newest first, titles at one employer together', async () => {
    // made in the opposite order of what is expected
    const degree = await approve(school, await container('school'));
    const older = await approve(
      project('Meal Tracker', '2019', '2019'),
      await container('project'),
    );
    const newer = await approve(
      project('Route Planner', '2024', 'present'),
      await container('project'),
    );
    const works = await container('job');
    const junior = await approve(job('Junior Engineer', 'Example Works', '2016', '2018'), works);
    const other = await approve(
      job('Engineer', 'Northwind Labs', '2019', '2021-05'),
      await container('job'),
    );
    const senior = await approve(job('Senior Engineer', 'Example Works', '2022', 'present'), works);
    await facts.createFact(
      await container('job'),
      job('Pending', 'Nowhere', '2025', 'present'),
      manual,
    );
    const applicationId = await newApplication();

    const draft = await drafts.create(applicationId);

    expect(draft).toMatchObject({
      applicationId,
      revision: 1,
      suggestions: [],
      checks: {},
      headingChecks: {},
      document: { header: contact, pageTarget: 1 },
    });
    expect(draft.document.sections.map((s) => s.heading)).toEqual([
      'Work experience',
      'Projects',
      'Education',
      'Skills',
    ]);
    expect(section(draft, 'Work experience').entries).toEqual(
      [
        [senior, 'Senior Engineer', 'Example Works', '2022', 'present'],
        [junior, 'Junior Engineer', 'Example Works', '2016', '2018'],
        [other, 'Engineer', 'Northwind Labs', '2019', '2021-05'],
      ].map(([held, title, org, start, end]) => ({
        id: (held as typeof senior).factId,
        containerId: (held as typeof senior).containerId,
        title,
        org,
        dates: { start, end },
        units: [],
      })),
    );
    expect(section(draft, 'Projects').entries.map((e) => [e.id, e.title, e.org])).toEqual([
      [newer.factId, 'Route Planner', null],
      [older.factId, 'Meal Tracker', null],
    ]);
    expect(section(draft, 'Education').entries).toMatchObject([
      {
        id: degree.factId,
        title: 'Bachelor of Science, Physics',
        org: 'Sample State University',
      },
    ]);
    expect(section(draft, 'Skills').entries).toMatchObject([
      { containerId: null, title: null, org: null, dates: null, units: [] },
    ]);
    expect(await drafts.get(applicationId)).toEqual(draft);
  });

  it('heads nothing with a fact that has not started yet', async () => {
    await approve(job('Engineer', 'Example Works', '2099-02', 'present'), await container('job'));
    await approve(project('Route Planner', '2099', 'present'), await container('project'));
    await approve(
      { ...school, period: { start: '2099', end: 'present' } },
      await container('school'),
    );

    const draft = await drafts.create(await newApplication());

    expect(entries(draft)).toHaveLength(1);
    expect(entries(draft)[0]).toMatchObject({ containerId: null, title: null });
  });

  // one date of an education is its graduation, also where it stands as the start
  it('gives an education that is still to be finished its entry', async () => {
    await approve(
      { ...school, period: { start: '2099-05', end: null } },
      await container('school'),
    );

    const draft = await drafts.create(await newApplication());

    expect(section(draft, 'Education').entries).toMatchObject([
      { dates: { start: '2099-05', end: null } },
    ]);
  });

  it('keeps the newest entries of a section that has too many', async () => {
    const works = await container('job');
    for (let year = 1971; year <= 2000; year += 1) {
      await approve(job(`Title ${year}`, 'Northwind Labs', `${year}`, `${year}`), works);
    }
    // the older title at this employer is older than all of them, so it is the one left out
    const other = await container('job');
    await approve(job('Title 1970', 'Example Works', '1970', '1970'), other);
    await approve(job('Title 2001', 'Example Works', '2001', '2001'), other);

    const draft = await drafts.create(await newApplication());

    const held = section(draft, 'Work experience').entries.map((e) => e.title);
    expect(held).toHaveLength(30);
    expect([held[0], held[1], held.at(-1)]).toEqual(['Title 2001', 'Title 2000', 'Title 1972']);
  });

  it('is refused for an unknown application, without contact details and a second time', async () => {
    await expect(drafts.create(randomUUID())).rejects.toThrow(NotFoundException);
    const applicationId = await newApplication();
    await expect(drafts.get(applicationId)).rejects.toThrow(NotFoundException);

    await admin.query('DELETE FROM profile');
    await expect(drafts.create(applicationId)).rejects.toThrow(/contact details/);
    await saveContact(contact);

    const results = await Promise.allSettled([
      drafts.create(applicationId),
      drafts.create(applicationId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(drafts.create(applicationId)).rejects.toThrow(ConflictException);
  });
});

describe('updateUnit', () => {
  it('raises both revisions and wipes what was checked and approved of the unit', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool', 'Wrote a sample');
    const [first, second] = [unitOf(draft, ids[0]!), unitOf(draft, ids[1]!)];
    await validate(draft, first);
    await validate(draft, second);

    const next = await drafts.updateUnit(
      draft.id,
      first.id,
      first.revision,
      content('Wrote a sample tool', done.revisionId),
    );

    expect(unitOf(next, first.id)).toEqual({
      ...first,
      revision: 2,
      text: 'Wrote a sample tool',
    });
    expect(next.revision).toBe(draft.revision + 1);
    expect(unitOf(next, second.id)).toEqual(second);
    expect(await validations(next)).toEqual([second.id]);
    expect(await read(next)).toEqual(next);
  });

  it('counts a change of the evidence alone as an edit', async () => {
    const { draft, ids } = await withUnits('Wrote a sample tool');
    await validate(draft, unitOf(draft, ids[0]!));

    const next = await drafts.updateUnit(draft.id, ids[0]!, 1, {
      text: 'Wrote a sample tool',
      supportingFactRevisionIds: [],
    });

    expect(unitOf(next, ids[0]!).revision).toBe(2);
    expect(await validations(next)).toEqual([]);
    expect(next.checks[ids[0]!]).toMatchObject([{ code: 'evidence_invalid' }]);
  });

  it('takes an unchanged text and evidence as no edit', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    await validate(draft, unitOf(draft, ids[0]!));

    const same = await drafts.updateUnit(
      draft.id,
      ids[0]!,
      1,
      content('  Wrote  a tool ', done.revisionId),
    );

    expect(same).toEqual(draft);
    expect(await validations(same)).toEqual([ids[0]]);
  });

  it('refuses an edit of another revision, without saying what is there', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    await drafts.updateUnit(draft.id, ids[0]!, 1, content('Secret text', done.revisionId));

    const refused = await drafts
      .updateUnit(draft.id, ids[0]!, 1, content('Wrote more', done.revisionId))
      .then(
        () => null,
        (error: unknown) => error as ConflictException,
      );

    expect(refused).toBeInstanceOf(ConflictException);
    expect(JSON.stringify(refused!.getResponse())).not.toContain('Secret');
    expect(unitOf(await read(draft), ids[0]!)).toMatchObject({ text: 'Secret text', revision: 2 });
  });

  it('lets one of two edits of a unit at once win', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');

    const results = await together(draft.id, () =>
      ['Wrote the first', 'Wrote the second'].map((text) =>
        drafts.updateUnit(draft.id, ids[0]!, 1, content(text, done.revisionId)),
      ),
    );

    const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const lost = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
    expect(won).toHaveLength(1);
    expect(lost).toEqual([expect.any(ConflictException)]);
    const after = await read(draft);
    expect(unitOf(after, ids[0]!)).toEqual(unitOf(won[0]!, ids[0]!));
    expect(after.revision).toBe(draft.revision + 1);
  });

  it('keeps both of two edits of two units at once', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool', 'Wrote a sample');

    const results = await together(draft.id, () =>
      ids.map((id, at) =>
        drafts.updateUnit(draft.id, id, 1, content(`Wrote number ${at}`, done.revisionId)),
      ),
    );

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const after = await read(draft);
    expect(ids.map((id) => unitOf(after, id).text)).toEqual(['Wrote number 0', 'Wrote number 1']);
    expect(after.revision).toBe(draft.revision + 2);
  });

  it('refuses an unknown draft or unit', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    const edit = content('Wrote more', done.revisionId);
    await expect(drafts.updateUnit(randomUUID(), ids[0]!, 1, edit)).rejects.toThrow(
      NotFoundException,
    );
    const removed = await drafts.removeUnit(draft.id, ids[0]!, draft.revision);
    await expect(drafts.updateUnit(removed.id, ids[0]!, 1, edit)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('refuses a change that the revision number has no room for', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    await admin.query(
      `UPDATE document_draft SET document = replace(document::text, '"revision": 1', '"revision": 2147483647')::jsonb WHERE id = $1`,
      [draft.id],
    );

    await expect(
      drafts.updateUnit(draft.id, ids[0]!, 2_147_483_647, content('Wrote more', done.revisionId)),
    ).rejects.toThrow(ConflictException);

    await pg.db.execute(
      sql`UPDATE document_draft SET revision = 2147483647 WHERE id = ${draft.id}`,
    );
    await expect(drafts.setPageTarget(draft.id, 2_147_483_647, 2)).rejects.toThrow(
      ConflictException,
    );
  });

  it('stores what the checks refuse, and reads it with what they found', async () => {
    const { draft, held, ids } = await withUnits('Wrote a tool');
    const quoted = await approve(did('Asked to help start a team', 'quote_only'), held.containerId);

    const next = await drafts.updateUnit(
      draft.id,
      ids[0]!,
      1,
      content('Started a team', quoted.revisionId),
    );

    expect(unitOf(next, ids[0]!).text).toBe('Started a team');
    expect(next.checks[ids[0]!]).toMatchObject([{ code: 'quote_changed' }]);
  });

  it('flags evidence that belongs elsewhere than the entry that the unit stands under', async () => {
    const { draft, done, ids } = await withUnits('Wrote a sample tool');
    const text = 'Wrote a sample tool';
    const elsewhere = await approve(did(text), await container('job'));
    const nowhere = await approve(did(text), null);
    const claim = await approve(
      { kind: 'skill_claim', schemaVersion: 1, skill: 'Go', detail: null },
      null,
    );
    let at = draft;
    const found = async (...revisionIds: string[]) => {
      at = await drafts.updateUnit(at.id, ids[0]!, unitOf(at, ids[0]!).revision, {
        text,
        supportingFactRevisionIds: revisionIds,
      });
      return at.checks[ids[0]!]!.map(({ code }) => code);
    };

    expect(await found(elsewhere.revisionId)).toEqual(['evidence_invalid']);
    expect(await found(done.revisionId, elsewhere.revisionId)).toEqual(['evidence_invalid']);
    // work that names no job is not this job's either, while a skill may be shown anywhere
    expect(await found(nowhere.revisionId)).toEqual(['evidence_invalid']);
    expect(await found(done.revisionId, claim.revisionId)).toEqual([]);

    // an entry that stands for no job takes the evidence of any
    const skills = section(at, 'Skills').entries[0]!.id;
    const added = await drafts.addUnit(at.id, skills, at.revision, {
      kind: 'skill_item',
      ...content(text, elsewhere.revisionId),
    });
    expect(added.checks[section(added, 'Skills').entries[0]!.units[0]!.id]).toEqual([]);
  });

  it('rewrites nothing when a fact is retired, and says so on read', async () => {
    const { draft, held, done, entryId, ids } = await withUnits('Wrote a sample tool');
    expect(draft.checks).toEqual({ [ids[0]!]: [] });
    await facts.retire(done.factId);
    await facts.retire(held.factId);

    const after = await read(draft);

    expect(after.document).toEqual(draft.document);
    expect(after.checks[ids[0]!]).toMatchObject([{ code: 'evidence_invalid' }]);
    expect(Object.keys(after.headingChecks)).toEqual([entryId]);
  });
});

describe('a model text', () => {
  it('goes into the unit that it was made for', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    await validate(draft, unitOf(draft, ids[0]!));

    const applied = await drafts.applyAiUnit(
      draft.id,
      ids[0]!,
      1,
      content('Wrote a sample tool', done.revisionId),
    );

    expect(applied).toBe('applied');
    const after = await read(draft);
    expect(unitOf(after, ids[0]!)).toMatchObject({ text: 'Wrote a sample tool', revision: 2 });
    expect(after.suggestions).toEqual([]);
    expect(await validations(after)).toEqual([]);
  });

  it('becomes a suggestion when the unit was edited meanwhile', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    const edited = await drafts.updateUnit(
      draft.id,
      ids[0]!,
      1,
      content('Typed by me', done.revisionId),
    );

    expect(
      await drafts.applyAiUnit(draft.id, ids[0]!, 1, content('From a model', done.revisionId)),
    ).toBe('suggested');

    const after = await read(draft);
    expect(after.document).toEqual(edited.document);
    expect(after.suggestions).toMatchObject([
      {
        unitId: ids[0],
        madeForRevision: 1,
        text: 'From a model',
        supportingFactRevisionIds: [done.revisionId],
      },
    ]);
  });

  it('is dropped when the unit is gone, and checked like any input', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    const after = await drafts.removeUnit(draft.id, ids[0]!, draft.revision);

    expect(await drafts.applyAiUnit(draft.id, ids[0]!, 1, content('Late', done.revisionId))).toBe(
      'dropped',
    );
    expect(await read(draft)).toEqual(after);
    for (const text of ['', 'a \u0000 b', 'x'.repeat(1001)]) {
      await expect(
        drafts.applyAiUnit(draft.id, ids[0]!, 1, content(text, done.revisionId)),
      ).rejects.toThrow();
    }
  });
});

describe('suggestions', () => {
  // a unit that was edited while a model wrote for it
  async function suggested() {
    const made = await withUnits('Wrote a tool');
    const { draft, done, ids } = made;
    await drafts.updateUnit(draft.id, ids[0]!, 1, content('Typed by me', done.revisionId));
    await drafts.applyAiUnit(draft.id, ids[0]!, 1, content('From a model', done.revisionId));
    const after = await read(draft);
    return { ...made, draft: after, suggestionId: after.suggestions[0]!.id };
  }

  it('is taken at the revision that the user saw, once', async () => {
    const { draft, ids, suggestionId } = await suggested();
    await validate(draft, unitOf(draft, ids[0]!));

    const next = await drafts.acceptSuggestion(suggestionId, 2);

    expect(unitOf(next, ids[0]!)).toMatchObject({ text: 'From a model', revision: 3 });
    expect(next.suggestions).toEqual([]);
    expect(await validations(next)).toEqual([]);
    await expect(drafts.acceptSuggestion(suggestionId, 3)).rejects.toThrow(ConflictException);
    await expect(drafts.discardSuggestion(suggestionId)).rejects.toThrow(ConflictException);
  });

  it('is refused after another edit', async () => {
    const { draft, done, ids, suggestionId } = await suggested();
    await drafts.updateUnit(draft.id, ids[0]!, 2, content('Typed again', done.revisionId));

    await expect(drafts.acceptSuggestion(suggestionId, 2)).rejects.toThrow(ConflictException);

    const after = await read(draft);
    expect(unitOf(after, ids[0]!).text).toBe('Typed again');
    expect(after.suggestions).toHaveLength(1);
  });

  it('is discarded, and then not taken', async () => {
    const { draft, suggestionId } = await suggested();

    const next = await drafts.discardSuggestion(suggestionId);

    expect(next.suggestions).toEqual([]);
    expect(next.document).toEqual(draft.document);
    expect(next.revision).toBe(draft.revision);
    await expect(drafts.acceptSuggestion(suggestionId, 2)).rejects.toThrow(ConflictException);
    await expect(drafts.acceptSuggestion(randomUUID(), 2)).rejects.toThrow(NotFoundException);
    await expect(drafts.discardSuggestion(randomUUID())).rejects.toThrow(NotFoundException);
  });

  it('goes with its unit', async () => {
    const { draft, ids, suggestionId } = await suggested();

    const next = await drafts.removeUnit(draft.id, ids[0]!, draft.revision);

    expect(next.suggestions).toEqual([]);
    await expect(drafts.acceptSuggestion(suggestionId, 2)).rejects.toThrow(ConflictException);
  });
});

describe('changes to the structure', () => {
  it('adds a unit to an entry, up to 40', async () => {
    const { draft, done, entryId } = await withUnits();
    const add = (revision: number, entry = entryId) =>
      drafts.addUnit(draft.id, entry, revision, {
        kind: 'bullet',
        ...content('Wrote a tool', done.revisionId),
      });

    const one = await add(draft.revision);
    expect(one.revision).toBe(draft.revision + 1);
    expect(units(one)).toEqual([
      {
        id: expect.any(String),
        revision: 1,
        kind: 'bullet',
        text: 'Wrote a tool',
        supportingFactRevisionIds: [done.revisionId],
      },
    ]);
    await expect(add(draft.revision)).rejects.toThrow(ConflictException);
    await expect(add(one.revision, randomUUID())).rejects.toThrow(NotFoundException);

    let full = one;
    while (units(full).length < 40) {
      full = await add(full.revision);
    }
    await expect(add(full.revision)).rejects.toThrow(UnprocessableEntityException);
  });

  it('removes and moves units, at the revision of the draft that the user saw', async () => {
    const { draft, ids } = await withUnits('one', 'two', 'three');
    const texts = (d: DraftResponse) => units(d).map((unit) => unit.text);
    await validate(draft, unitOf(draft, ids[2]!));

    const moved = await drafts.moveUnit(draft.id, ids[2]!, draft.revision, 0);
    expect(texts(moved)).toEqual(['three', 'one', 'two']);
    expect(moved.revision).toBe(draft.revision + 1);
    // the text is what it was, so its approval stays
    expect(await validations(moved)).toEqual([ids[2]]);
    await expect(drafts.moveUnit(moved.id, ids[2]!, draft.revision, 1)).rejects.toThrow(
      ConflictException,
    );
    await expect(drafts.moveUnit(moved.id, ids[2]!, moved.revision, 3)).rejects.toThrow(
      BadRequestException,
    );
    await expect(drafts.moveUnit(moved.id, randomUUID(), moved.revision, 0)).rejects.toThrow(
      NotFoundException,
    );
    expect(await drafts.moveUnit(moved.id, ids[2]!, moved.revision, 0)).toEqual(moved);

    await expect(drafts.removeUnit(moved.id, ids[2]!, draft.revision)).rejects.toThrow(
      ConflictException,
    );
    const removed = await drafts.removeUnit(moved.id, ids[2]!, moved.revision);
    expect(texts(removed)).toEqual(['one', 'two']);
    expect(await validations(removed)).toEqual([]);
    await expect(drafts.removeUnit(removed.id, ids[2]!, removed.revision)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('reorders the sections and sets the page target', async () => {
    const draft = await drafts.create(await newApplication());
    const ids = draft.document.sections.map((s) => s.id);
    const reversed = [...ids].reverse();

    const next = await drafts.setSectionOrder(draft.id, 1, reversed);
    expect(next.document.sections.map((s) => s.id)).toEqual(reversed);
    expect(next.revision).toBe(2);
    await expect(drafts.setSectionOrder(draft.id, 1, ids)).rejects.toThrow(ConflictException);
    for (const wrong of [ids.slice(1), [...ids.slice(1), ids[1]!], [...ids, randomUUID()]]) {
      await expect(drafts.setSectionOrder(draft.id, 2, wrong)).rejects.toThrow(BadRequestException);
    }

    const two = await drafts.setPageTarget(draft.id, 2, 2);
    expect(two).toMatchObject({ revision: 3, document: { pageTarget: 2 } });
    expect((await drafts.setPageTarget(draft.id, 3, 2)).revision).toBe(3);
    await expect(drafts.setPageTarget(draft.id, 2, 1)).rejects.toThrow(ConflictException);
  });
});

describe('refreshHeadings', () => {
  const refresh = (draft: DraftResponse) => drafts.refreshHeadings(draft.id, draft.revision);
  const titles = (draft: DraftResponse, heading = 'Work experience') =>
    section(draft, heading).entries.map((e) => [e.id, e.title]);
  const write = (draft: DraftResponse, entryId: string, revisionId: string) =>
    drafts.addUnit(draft.id, entryId, draft.revision, {
      kind: 'bullet',
      ...content('Wrote a sample tool', revisionId),
    });

  it('writes each entry and the header from the facts as they are now', async () => {
    const works = await container('job');
    const junior = await approve(job('Junior Engineer', 'Example Works', '2016', '2018'), works);
    const senior = await approve(job('Senior Engineer', 'Example Works', '2019', 'present'), works);
    const done = await approve(did('Wrote a sample tool'), works);
    let draft = await drafts.create(await newApplication());
    draft = await write(draft, junior.factId, done.revisionId);
    const [unit] = units(draft);
    await validate(draft, unit!);

    expect(await refresh(draft)).toEqual(draft);

    // both titles change, and each entry must get its own
    await revise(senior.factId, job('Staff Engineer', 'Example Works', '2019', '2025'));
    await revise(junior.factId, job('Engineer', 'Example Works', '2016', '2018'));
    const moved = { ...contact, emails: ['new@example.com'] };
    await saveContact(moved);
    const stale = await read(draft);
    expect(Object.keys(stale.headingChecks).sort()).toEqual([senior.factId, junior.factId].sort());

    const next = await refresh(draft);

    expect(next.revision).toBe(draft.revision + 1);
    expect(next.document.header).toEqual(moved);
    expect(titles(next)).toEqual([
      [senior.factId, 'Staff Engineer'],
      [junior.factId, 'Engineer'],
    ]);
    expect(next.headingChecks).toEqual({});
    expect(units(next)).toEqual([unit]);
    expect(await validations(next)).toEqual([unit!.id]);
  });

  it('adds an entry for each fact that was approved since, newest first', async () => {
    const works = await container('job');
    const junior = await approve(job('Junior Engineer', 'Example Works', '2016', '2018'), works);
    const done = await approve(did('Wrote a sample tool'), works);
    let draft = await drafts.create(await newApplication());
    draft = await write(draft, junior.factId, done.revisionId);
    const skills = section(draft, 'Skills');

    const other = await approve(
      job('Engineer', 'Northwind Labs', '2019', '2020'),
      await container('job'),
    );
    const senior = await approve(job('Senior Engineer', 'Example Works', '2022', 'present'), works);
    const degree = await approve(school, await container('school'));
    const tool = await approve(
      project('Route Planner', '2024', 'present'),
      await container('project'),
    );
    const next = await refresh(draft);

    expect(titles(next)).toEqual([
      [senior.factId, 'Senior Engineer'],
      [junior.factId, 'Junior Engineer'],
      [other.factId, 'Engineer'],
    ]);
    expect(titles(next, 'Education')).toEqual([[degree.factId, 'Bachelor of Science, Physics']]);
    expect(titles(next, 'Projects')).toEqual([[tool.factId, 'Route Planner']]);
    expect(section(next, 'Skills')).toEqual(skills);
    expect(units(next)).toEqual(units(draft));
    expect(await refresh(next)).toEqual(next);
  });

  it('drops an entry without text whose fact is no longer in use, and keeps one with text', async () => {
    const works = await container('job');
    const kept = await approve(job('Engineer', 'Example Works', '2016', '2018'), works);
    const done = await approve(did('Wrote a sample tool'), works);
    const gone = await approve(
      job('Intern', 'Northwind Labs', '2015', '2015'),
      await container('job'),
    );
    const later = await approve(
      job('Advisor', 'Sample Trust', '2014', '2014'),
      await container('job'),
    );
    let draft = await drafts.create(await newApplication());
    draft = await write(draft, kept.factId, done.revisionId);
    await facts.retire(kept.factId);
    await facts.retire(gone.factId);
    // revised to a date that is still ahead, so it heads nothing yet
    await revise(later.factId, job('Advisor', 'Sample Trust', '2099', 'present'));
    expect(Object.keys((await read(draft)).headingChecks).sort()).toEqual(
      [kept.factId, gone.factId, later.factId].sort(),
    );

    const next = await refresh(draft);

    // nothing says what its heading should be now, so it stays and is still reported
    expect(titles(next)).toEqual([[kept.factId, 'Engineer']]);
    expect(Object.keys(next.headingChecks)).toEqual([kept.factId]);
    expect(units(next)).toEqual(units(draft));
    const emptied = await drafts.removeUnit(next.id, units(next)[0]!.id, next.revision);
    expect(titles(await refresh(emptied))).toEqual([]);
  });

  it('never drops text to make room in a full section', async () => {
    const works = await container('job');
    const oldest = await approve(job('First', 'Example Works', '1970', '1970'), works);
    const done = await approve(did('Wrote a sample tool'), works);
    let draft = await drafts.create(await newApplication());
    draft = await write(draft, oldest.factId, done.revisionId);
    for (let year = 1971; year <= 2000; year += 1) {
      await approve(job(`Title ${year}`, 'Northwind Labs', `${year}`, `${year}`), works);
    }

    const next = await refresh(draft);

    const held = section(next, 'Work experience').entries.map((e) => e.title);
    expect(held).toHaveLength(30);
    expect([held[0], held.at(-2), held.at(-1)]).toEqual(['Title 2000', 'Title 1972', 'First']);
    expect(units(next)).toEqual(units(draft));
  });

  it('is refused at another revision of the draft, and for an unknown one', async () => {
    const draft = await drafts.create(await newApplication());
    await saveContact({ ...contact, emails: ['new@example.com'] });
    await drafts.setPageTarget(draft.id, draft.revision, 2);

    await expect(refresh(draft)).rejects.toThrow(ConflictException);
    expect((await read(draft)).document.header).toEqual(contact);
    await expect(drafts.refreshHeadings(randomUUID(), 1)).rejects.toThrow(NotFoundException);
  });
});

describe('the link of a project', () => {
  const route = (url: string | null) => project('Route Planner', '2024', 'present', url);
  const linked = async () => {
    await approve(job('Engineer', 'Example Works', '2020', 'present'), await container('job'));
    return approve(route('https://example.org/routes'), await container('project'));
  };
  const urlOf = (draft: DraftResponse) => section(draft, 'Projects').entries[0]!.url;

  it('is copied to a new draft, and written again with the headings', async () => {
    const made = await linked();
    let draft = await drafts.create(await newApplication());

    expect(urlOf(draft)).toBe('https://example.org/routes');
    expect(section(draft, 'Work experience').entries[0]).not.toHaveProperty('url');
    expect(draft.headingChecks).toEqual({});

    for (const url of ['https://example.org/planner', null]) {
      await revise(made.factId, route(url));
      expect(Object.keys((await read(draft)).headingChecks)).toEqual([made.factId]);
      draft = await drafts.refreshHeadings(draft.id, draft.revision);
      expect(urlOf(draft)).toBe(url);
      expect(draft.headingChecks).toEqual({});
    }
  });

  it('is written by tailoring, in a new draft and in one that there is', async () => {
    const made = await linked();
    const applicationId = await newApplication();
    const tailor = () =>
      pg.db.transaction((tx) => drafts.tailor(tx, applicationId, () => new Map()));

    await tailor();
    expect(urlOf(await drafts.get(applicationId))).toBe('https://example.org/routes');

    await revise(made.factId, route('https://example.org/planner'));
    await tailor();
    expect(urlOf(await drafts.get(applicationId))).toBe('https://example.org/planner');
  });
});

describe('leaving an entry out', () => {
  const titles = (draft: DraftResponse) =>
    section(draft, 'Work experience').entries.map((e) => e.title);
  async function twoJobs() {
    const made = await withUnits('Wrote a tool');
    const other = await approve(
      job('Intern', 'Northwind Labs', '2015', '2015'),
      await container('job'),
    );
    const draft = await drafts.refreshHeadings(made.draft.id, made.draft.revision);
    return { ...made, draft, other };
  }

  it('drops the entry with its text, and keeps it out when the headings are written again', async () => {
    const { draft, done, entryId, ids } = await twoJobs();
    await validate(draft, unitOf(draft, ids[0]!));
    await drafts.updateUnit(draft.id, ids[0]!, 1, content('Typed by me', done.revisionId));
    await drafts.applyAiUnit(draft.id, ids[0]!, 1, content('From a model', done.revisionId));
    const before = await read(draft);
    await validate(before, unitOf(before, ids[0]!));

    const next = await drafts.removeEntry(before.id, entryId, before.revision);

    expect(titles(next)).toEqual(['Intern']);
    expect(next.revision).toBe(before.revision + 1);
    expect(units(next)).toEqual([]);
    expect(next.suggestions).toEqual([]);
    expect(await validations(next)).toEqual([]);
    const refreshed = await drafts.refreshHeadings(next.id, next.revision);
    expect(refreshed).toEqual(next);
  });

  it('is undone without the text, and the entry is then headed by the record again', async () => {
    const { draft, entryId } = await twoJobs();
    const without = await drafts.removeEntry(draft.id, entryId, draft.revision);

    const next = await drafts.restoreEntry(without.id, entryId, without.revision);

    expect(titles(next)).toEqual(['Engineer', 'Intern']);
    expect(units(next)).toEqual([]);
    expect(next.document.removedEntries).toEqual([]);
    expect(next.headingChecks).toEqual({});
  });

  it('is refused at another revision, for skills and for what is not there', async () => {
    const { draft, entryId } = await twoJobs();
    const skills = section(draft, 'Skills').entries[0]!.id;

    await expect(drafts.removeEntry(draft.id, entryId, 1)).rejects.toThrow(ConflictException);
    await expect(drafts.removeEntry(draft.id, skills, draft.revision)).rejects.toThrow(
      NotFoundException,
    );
    await expect(drafts.removeEntry(draft.id, randomUUID(), draft.revision)).rejects.toThrow(
      NotFoundException,
    );
    await expect(drafts.restoreEntry(draft.id, entryId, draft.revision)).rejects.toThrow(
      NotFoundException,
    );
    const without = await drafts.removeEntry(draft.id, entryId, draft.revision);
    await expect(drafts.restoreEntry(without.id, entryId, draft.revision)).rejects.toThrow(
      ConflictException,
    );
  });
});

describe('the text that tailoring writes', () => {
  const line = (text: string, revisionId: string) => ({
    kind: 'bullet' as const,
    ...content(text, revisionId),
    origin: 'worded' as const,
  });
  // tailoring that writes these lines under the first job
  const tailor = (applicationId: string, ...lines: ReturnType<typeof line>[]) =>
    pg.db.transaction((tx) =>
      drafts.tailor(tx, applicationId, (document) => {
        const [first, ...others] = document.sections[0]!.entries;
        return new Map([[first!.id, lines], ...others.map((e) => [e.id, []] as const)]);
      }),
    );
  async function oneJob() {
    const works = await container('job');
    await approve(job('Engineer', 'Example Works', '2020', 'present'), works);
    const tool = await approve(did('Wrote a sample tool'), works);
    const docs = await approve(did('Wrote the docs'), works);
    return { works, tool, docs, applicationId: await newApplication() };
  }

  it('makes the draft when there is none', async () => {
    const { tool, applicationId } = await oneJob();

    await tailor(applicationId, line('Wrote a tool', tool.revisionId));

    const draft = await drafts.get(applicationId);
    expect(draft).toMatchObject({ revision: 1, suggestions: [] });
    expect(units(draft)).toEqual([
      {
        id: expect.any(String),
        revision: 1,
        ...line('Wrote a tool', tool.revisionId),
      },
    ]);
  });

  it('replaces what it wrote before, and takes the approval with it', async () => {
    const { tool, docs, applicationId } = await oneJob();
    await tailor(applicationId, line('Wrote a tool', tool.revisionId));
    const before = await drafts.get(applicationId);
    await validate(before, units(before)[0]!);

    await tailor(applicationId, line('Wrote docs', docs.revisionId));

    const next = await drafts.get(applicationId);
    expect(units(next).map((u) => u.text)).toEqual(['Wrote docs']);
    expect(next.revision).toBe(2);
    expect(await validations(next)).toEqual([]);
  });

  it('keeps what the user wrote or changed, with its own line beside it as a suggestion', async () => {
    const { tool, docs, applicationId } = await oneJob();
    await tailor(applicationId, line('Wrote a tool', tool.revisionId));
    let draft = await drafts.get(applicationId);
    const [mine] = units(draft);
    draft = await drafts.updateUnit(draft.id, mine!.id, 1, content('My tool', tool.revisionId));
    expect(units(draft)[0]!.origin).toBeUndefined();
    const entryId = section(draft, 'Work experience').entries[0]!.id;
    draft = await drafts.addUnit(draft.id, entryId, draft.revision, {
      kind: 'bullet',
      ...content('Added by me', tool.revisionId),
    });
    const kept = units(draft);
    await validate(draft, kept[0]!);
    // the fact was revised since the user's line was written
    const revised = await revise(tool.factId, did('Wrote a better sample tool'));

    const again = () =>
      tailor(
        applicationId,
        line('Wrote the docs', docs.revisionId),
        line('Wrote a better tool', revised),
      );
    await again();
    await again();

    const next = await drafts.get(applicationId);
    expect(units(next).map((u) => u.text)).toEqual(['Wrote the docs', 'My tool', 'Added by me']);
    expect(units(next).slice(1)).toEqual(kept);
    expect(await validations(next)).toEqual([kept[0]!.id]);
    expect(next.suggestions).toMatchObject([
      {
        unitId: kept[0]!.id,
        madeForRevision: 2,
        text: 'Wrote a better tool',
        supportingFactRevisionIds: [revised],
      },
    ]);
  });

  it('offers every line of the facts that one text of the user cites', async () => {
    const { tool, docs, applicationId } = await oneJob();
    await tailor(applicationId);
    let draft = await drafts.get(applicationId);
    const entryId = section(draft, 'Work experience').entries[0]!.id;
    draft = await drafts.addUnit(draft.id, entryId, draft.revision, {
      kind: 'bullet',
      text: 'Wrote a tool and its docs',
      supportingFactRevisionIds: [tool.revisionId, docs.revisionId],
    });
    const again = () =>
      tailor(
        applicationId,
        line('Wrote a tool', tool.revisionId),
        line('Wrote docs', docs.revisionId),
      );

    await again();
    await again();

    const next = await drafts.get(applicationId);
    expect(units(next)).toEqual(units(draft));
    expect(next.suggestions.map((s) => [s.unitId, s.text]).sort()).toEqual([
      [units(draft)[0]!.id, 'Wrote a tool'],
      [units(draft)[0]!.id, 'Wrote docs'],
    ]);
  });

  // puts the user's text about `fact` under the first job entry
  async function mine(applicationId: string, fact: string) {
    await tailor(applicationId);
    const draft = await drafts.get(applicationId);
    const entryId = section(draft, 'Work experience').entries[0]!.id;
    return drafts.addUnit(draft.id, entryId, draft.revision, {
      kind: 'bullet',
      ...content('My tool', fact),
    });
  }
  const underJobs = async (applicationId: string) => {
    const draft = await drafts.get(applicationId);
    return {
      jobs: section(draft, 'Work experience').entries.map((entry) => [
        entry.title,
        entry.units.map((unit) => unit.text),
      ]),
      suggested: draft.suggestions.map((s) => [s.unitId, s.text]),
    };
  };

  it('offers a line for the user’s text of its fact under an older title of the job', async () => {
    const { works, tool, docs, applicationId } = await oneJob();
    const draft = await mine(applicationId, tool.revisionId);
    // newer, so the work without dates is its work now
    await approve(job('Senior Engineer', 'Example Works', '2024', 'present'), works);
    const again = () =>
      tailor(
        applicationId,
        line('Wrote a tool', tool.revisionId),
        line('Wrote docs', docs.revisionId),
      );

    await again();
    await again();

    expect(await underJobs(applicationId)).toEqual({
      jobs: [
        ['Senior Engineer', ['Wrote docs']],
        ['Engineer', ['My tool']],
      ],
      suggested: [[units(draft)[0]!.id, 'Wrote a tool']],
    });
  });

  it('writes a line although a text under another employer cites its fact', async () => {
    const { tool, applicationId } = await oneJob();
    const other = await container('job');
    await approve(job('Intern', 'Sample Trust', '2015', '2015'), other);
    await tailor(applicationId);
    const draft = await drafts.get(applicationId);
    const older = section(draft, 'Work experience').entries[1]!.id;
    await drafts.addUnit(draft.id, older, draft.revision, {
      kind: 'bullet',
      ...content('My tool', tool.revisionId),
    });

    await tailor(applicationId, line('Wrote a tool', tool.revisionId));

    expect(await underJobs(applicationId)).toEqual({
      jobs: [
        ['Engineer', ['Wrote a tool']],
        ['Intern', ['My tool']],
      ],
      suggested: [],
    });
  });

  it('suggests nothing that the user’s own text already says', async () => {
    const { tool, applicationId } = await oneJob();
    await tailor(applicationId);
    let draft = await drafts.get(applicationId);
    const entryId = section(draft, 'Work experience').entries[0]!.id;
    draft = await drafts.addUnit(draft.id, entryId, draft.revision, {
      kind: 'bullet',
      ...content('Wrote a tool', tool.revisionId),
    });

    await tailor(applicationId, line('Wrote a tool', tool.revisionId));

    expect(await drafts.get(applicationId)).toEqual(draft);
  });

  it('never gives an entry more texts than it holds, at the cost of its own', async () => {
    const { tool, docs, applicationId } = await oneJob();
    await tailor(applicationId);
    let draft = await drafts.get(applicationId);
    const entryId = section(draft, 'Work experience').entries[0]!.id;
    for (let i = 0; i < 39; i += 1) {
      draft = await drafts.addUnit(draft.id, entryId, draft.revision, {
        kind: 'bullet',
        ...content(`Mine ${'x'.repeat(i + 1)}`, tool.revisionId),
      });
    }

    await tailor(
      applicationId,
      line('Wrote the docs', docs.revisionId),
      line('Wrote docs too', docs.revisionId),
    );

    const next = await drafts.get(applicationId);
    expect(units(next).map((u) => u.text)).toEqual([
      'Wrote the docs',
      ...units(draft).map((u) => u.text),
    ]);
  });

  it('adds what was approved since, and leaves out what the user removed', async () => {
    const { tool, applicationId } = await oneJob();
    await tailor(applicationId, line('Wrote a tool', tool.revisionId));
    const draft = await drafts.get(applicationId);
    const [entry] = section(draft, 'Work experience').entries;
    await approve(job('Intern', 'Northwind Labs', '2015', '2015'), await container('job'));
    await drafts.removeEntry(draft.id, entry!.id, draft.revision);

    await tailor(applicationId);

    const next = await drafts.get(applicationId);
    expect(section(next, 'Work experience').entries.map((e) => e.title)).toEqual(['Intern']);
    expect(next.document.removedEntries).toEqual([entry!.id]);
  });
});

describe('a write that the database refuses', () => {
  it('names no text of the document', async () => {
    const { draft, done, ids } = await withUnits('Wrote a tool');
    await admin.query(
      'ALTER TABLE document_draft ADD CONSTRAINT refuse_all CHECK (false) NOT VALID',
    );
    try {
      const failure = await drafts
        .updateUnit(draft.id, ids[0]!, 1, content('A private line', done.revisionId))
        .then(
          () => undefined,
          (error: unknown) => error as Error,
        );
      const made = await drafts.create(await newApplication()).then(
        () => undefined,
        (error: unknown) => error as Error,
      );

      for (const error of [failure, made]) {
        expect(error?.message).toContain('refuse_all');
        // what Nest would log
        expect(inspect(error, { depth: 10 })).not.toMatch(/private line|Alex Example/);
      }
    } finally {
      await admin.query('ALTER TABLE document_draft DROP CONSTRAINT refuse_all');
    }
  });
});
