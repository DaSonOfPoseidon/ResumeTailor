// The dictionary of skill names as the migrations leave it
import { randomUUID } from 'node:crypto';
import type { PostingAnalysis, Unit } from '@resumetailor/shared';
import { Pool } from 'pg';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import type { ApprovedFact } from '../facts/facts.service.js';
import { checkUnit } from '../truth/code-checks.js';
import { settleItems } from './settle.js';
import { type SkillEntry, termIndex } from './terms.js';

let testDb: TestDb;
let skills: SkillEntry[];

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  const pool = new Pool({ connectionString: testDb.urls.rt_app });
  skills = (await pool.query<SkillEntry>('SELECT canonical, synonyms FROM skill')).rows;
  await pool.end();
});

afterAll(() => testDb.stop());

const names = () => skills.flatMap(({ canonical, synonyms }) => [canonical, ...synonyms]);

it.each(['C++', 'Python', 'Java', 'Kotlin', 'Rust', 'PHP', 'SQL', 'Docker', 'Linux', 'Git'])(
  'knows %s',
  (name) => {
    expect(skills.map(({ canonical }) => canonical)).toContain(name);
  },
);

it.each([
  ['Kafka', 'Apache Kafka'],
  ['Mongo', 'MongoDB'],
  ['dotnet', '.NET'],
  ['Postgres', 'PostgreSQL'],
])('takes %s for %s', (name, canonical) => {
  const same = termIndex(skills);
  expect(same(name)).toBe(same(canonical));
});

it('gives no name to two skills', () => {
  const all = names().map((name) => name.toLowerCase());
  expect(all.filter((name, i) => all.indexOf(name) !== i)).toEqual([]);
});

// a name is also read in the text of the work, so an ordinary word would count work that is none of it
it.each(['R', 'Swift', 'Spring', 'Express', 'Spark', 'Helm', 'Chef', 'Puppet', 'Dart', 'Shell'])(
  'has no skill that is called %s alone',
  (word) => {
    expect(names().map((name) => name.toLowerCase())).not.toContain(word.toLowerCase());
  },
);

// a line of a resume needs no fact for a word that is only written like a skill's name
it('takes no ordinary word for a skill', () => {
  const work = fact({
    kind: 'accomplishment',
    text: 'Planned the delivery routes',
    use: 'free',
    action: null,
    object: null,
    method: null,
    context: null,
    skills: [],
    period: null,
    metrics: [],
  });
  const problems = checkUnit(
    {
      text: 'Led a bug bash, grew the salesforce and kept the angular, svelte layout as an elixir',
      supportingFactRevisionIds: [work.revisionId],
    } as Unit,
    [work],
    skills,
    new Date('2026-12-22T00:00:00Z'),
  );
  expect(problems.filter(({ code }) => code === 'skill_unsupported')).toEqual([]);
});

// the "SQL" of a shown "SQL Server" is no claim of its own
it.each([
  ['Tuned the SQL Server queries', 'MSSQL'],
  ['Styled it with Tailwind CSS', 'TailwindCSS'],
])('takes "%s" for shown by a fact that lists %s', (text, listed) => {
  const work = fact({
    kind: 'accomplishment',
    text: 'Planned the delivery routes',
    use: 'free',
    action: null,
    object: null,
    method: null,
    context: null,
    skills: [listed],
    period: null,
    metrics: [],
  });
  const problems = checkUnit(
    { text, supportingFactRevisionIds: [work.revisionId] } as Unit,
    [work],
    skills,
    new Date('2026-12-22T00:00:00Z'),
  );
  expect(problems).toEqual([]);
});

const fact = (payload: object): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId: 'job',
  payload: { schemaVersion: 1, ...payload } as ApprovedFact['payload'],
});

it.each(['C++', 'Python', 'Java'])(
  'counts no years of %s from work that does not name it, though it is asked for alone',
  (term) => {
    const job = fact({
      kind: 'employment',
      employer: 'Example Works',
      title: null,
      location: null,
      period: { start: '2023-01', end: '2025-12' },
    });
    const work = fact({
      kind: 'accomplishment',
      text: 'Planned the delivery routes',
      use: 'free',
      action: null,
      object: null,
      method: null,
      context: null,
      skills: [],
      period: null,
      metrics: [],
    });
    const itemId = randomUUID();
    const analysis: PostingAnalysis = {
      title: null,
      company: null,
      dropped: [],
      groups: [
        {
          id: randomUUID(),
          mode: 'all_of',
          items: [
            {
              id: itemId,
              kind: 'years',
              term,
              importance: 'required',
              hard: false,
              minYears: 1,
              sourceQuotes: [`1+ years of ${term}`],
            },
          ],
        },
      ],
    };
    const [settled] = settleItems(
      analysis,
      [
        {
          itemId,
          status: 'met',
          evidence: [job.revisionId, work.revisionId],
          reason: 'x',
          by: 'model',
        },
      ],
      [],
      [job, work],
      skills,
      new Date('2026-12-22T00:00:00Z'),
      new Map(),
    );
    expect(settled).toMatchObject({ status: 'unknown', evidence: [] });
  },
);
