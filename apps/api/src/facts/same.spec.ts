import type { FactPayload, FactResponse, FactRevisionResponse } from '@resumetailor/shared';
import { termIndex } from '../scoring/terms.js';
import { filled, groupsOf, type LiveFact, liveFacts, matchesOf, samePayload } from './same.js';

type Kind<K extends FactPayload['kind']> = Extract<FactPayload, { kind: K }>;
const canonical = termIndex([{ canonical: 'Go', synonyms: ['Golang'] }]);
const same = (a: FactPayload, b: FactPayload) => {
  const one = samePayload(a, b, canonical);
  // whichever stands first
  expect(samePayload(b, a, canonical)).toBe(one);
  return one;
};

const job = (fields: Partial<Kind<'employment'>> = {}): FactPayload => ({
  kind: 'employment',
  schemaVersion: 1,
  employer: 'Example Works',
  title: 'Engineer',
  location: null,
  period: { start: '2020-03', end: 'present' },
  ...fields,
});
const project = (fields: Partial<Kind<'project'>> = {}): FactPayload => ({
  kind: 'project',
  schemaVersion: 1,
  name: 'Sample Tool',
  period: { start: null, end: null },
  url: null,
  ...fields,
});
const school = (fields: Partial<Kind<'education'>> = {}): FactPayload => ({
  kind: 'education',
  schemaVersion: 1,
  institution: 'Example College',
  credential: 'Bachelor of Science',
  field: null,
  period: { start: null, end: '2016' },
  ...fields,
});
const certificate = (fields: Partial<Kind<'certification'>> = {}): FactPayload => ({
  kind: 'certification',
  schemaVersion: 1,
  name: 'Sample Certificate',
  issuer: null,
  issued: null,
  expires: null,
  ...fields,
});
const skill = (name: string, detail: string | null = null): FactPayload => ({
  kind: 'skill_claim',
  schemaVersion: 1,
  skill: name,
  detail,
});
const line = (text: string, fields: Partial<Kind<'accomplishment'>> = {}): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text,
  use: 'free',
  action: null,
  object: null,
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
  ...fields,
});

describe('samePayload', () => {
  it('takes jobs without case, punctuation and spacing', () => {
    expect(
      same(
        job(),
        job({ employer: ' example  works. ', title: 'ENGINEER', location: 'Springfield' }),
      ),
    ).toBe(true);
    expect(same(job({ title: 'Front-end Engineer' }), job({ title: 'Front end engineer' }))).toBe(
      true,
    );
  });

  it('keeps names apart that differ by a mark that belongs to them', () => {
    expect(same(job({ title: 'C Developer' }), job({ title: 'C++ Developer' }))).toBe(false);
    expect(same(job({ title: 'C++ Developer' }), job({ title: 'C# Developer' }))).toBe(false);
    expect(same(project({ name: 'Tool 2.0' }), project({ name: 'Tool 20' }))).toBe(false);
    // letters that differ by one mark are different letters
    expect(same(project({ name: 'が' }), project({ name: 'か' }))).toBe(false);
  });

  it('needs the employer and the title of both jobs', () => {
    expect(same(job(), job({ title: 'Senior Engineer' }))).toBe(false);
    expect(same(job(), job({ employer: 'Other Works' }))).toBe(false);
    expect(same(job({ employer: null }), job({ employer: null }))).toBe(false);
    expect(same(job({ title: null }), job())).toBe(false);
    expect(same(job({ title: '—' }), job({ title: '…' }))).toBe(false);
  });

  it('takes dates that fit: equal as far as both give them', () => {
    const on = (start: string | null, end: string | null) => job({ period: { start, end } });
    expect(same(on('2020', '2024'), on('2020-03', '2024-05'))).toBe(true);
    expect(same(on(null, null), on('2020-03', 'present'))).toBe(true);
    expect(same(on('2020-03', null), on(null, '2024'))).toBe(true);
    // a return to a job
    expect(same(on('2015', '2017'), on('2020', 'present'))).toBe(false);
    expect(same(on('2020-03', 'present'), on('2020-04', 'present'))).toBe(false);
    expect(same(on('2020', 'present'), on('2020', '2024'))).toBe(false);
    // dates that could not stand in one period
    expect(same(on('2020', null), on(null, '2018'))).toBe(false);
  });

  it('takes a project by its name, but never an unnamed one', () => {
    expect(same(project(), project({ period: { start: '2022', end: null } }))).toBe(true);
    expect(same(project(), project({ name: 'Other Tool' }))).toBe(false);
    expect(same(project({ name: 'Untitled project' }), project({ name: 'Untitled project' }))).toBe(
      false,
    );
    expect(
      same(project({ url: 'https://a.example.org' }), project({ url: 'https://b.example.org' })),
    ).toBe(false);
    expect(same(project({ url: 'https://a.example.org' }), project())).toBe(true);
  });

  it.each([
    ['Bachelor of Science - BS', 'Bachelor of Science'],
    ['Bachelor of Science – B.S.', 'Bachelor of Science'],
    ['Bachelor of Science, Physics', 'Bachelor of Science'],
    ['Bachelor of Science - BS, Physics', 'Bachelor of Science'],
    ['Master of Business Administration - MBA', 'Master of Business Administration'],
  ])('takes "%s" for the credential "%s"', (one, other) => {
    expect(same(school({ credential: one }), school({ credential: other }))).toBe(true);
  });

  it.each([
    ['Bachelor of Science', 'Master of Science'],
    ['Bachelor of Science', 'Bachelor of Sciences'],
    ['Bachelor of Science', 'Bachelor of Science in Physics'],
    ['Diploma', 'Postgraduate Diploma'],
    ['Bachelor of Science - Nursing', 'Bachelor of Science'],
    ['Associate of Science - IT', 'Associate of Science'],
    ['Bachelor of Science, Physics', 'Bachelor of Science, History'],
  ])('keeps the credential "%s" apart from "%s"', (one, other) => {
    expect(same(school({ credential: one }), school({ credential: other }))).toBe(false);
  });

  it('compares the field of a school, written by itself or after a comma', () => {
    const physics = school({ field: 'Physics' });
    expect(same(physics, school({ field: 'History' }))).toBe(false);
    expect(same(physics, school({ field: 'Applied Physics' }))).toBe(false);
    expect(same(physics, school({ credential: 'Bachelor of Science, History' }))).toBe(false);
    expect(same(physics, school({ credential: 'Bachelor of Science, Physics' }))).toBe(true);
    expect(same(physics, school({ credential: 'Bachelor of Science - BS' }))).toBe(true);
    // one says all that the other says, and more
    const honours = school({ credential: 'Bachelor of Science, Honours', field: 'Physics' });
    expect(same(physics, honours)).toBe(true);
  });

  it('takes two schools for one when every part of one field stands in the other', () => {
    const credential = 'Bachelor of Science, Data Studies';
    const fuller = school({ credential, field: 'Applied Statistics' });
    const dated = school({
      credential: 'Bachelor of Science - BS, Data Studies',
      period: { start: '2012', end: '2016' },
    });
    expect(same(fuller, dated)).toBe(true);
    // each has a part that the other lacks
    expect(same(fuller, school({ credential, field: 'History' }))).toBe(false);
    // the order of the parts is no difference
    const listed = school({ field: 'Applied Statistics, Data Studies' });
    expect(same(fuller, listed)).toBe(true);
  });

  it('takes a field for one with itself, with and without a comma before its "and"', () => {
    const one = school({ field: 'Ecology, Evolution, and Behavior' });
    const other = school({ field: 'Ecology, Evolution and Behavior' });
    expect(same(one, other)).toBe(true);
    // ... and nothing of it is added to a school that says it in the credential
    const inside = school({ credential: 'Bachelor of Science, Ecology, Evolution and Behavior' });
    expect(filled(inside, one, canonical)).toBeNull();
  });

  it('needs the institution and the credential of a school', () => {
    expect(same(school(), school({ institution: 'Other College' }))).toBe(false);
    expect(same(school({ institution: null }), school({ institution: null }))).toBe(false);
    expect(same(school({ credential: null }), school())).toBe(false);
    expect(same(school({ credential: null }), school({ credential: null }))).toBe(true);
  });

  it('reads the one date of a school as its graduation', () => {
    const on = (start: string | null, end: string | null) => school({ period: { start, end } });
    expect(same(on('2016', null), on('2012', '2016'))).toBe(true);
    expect(same(on(null, '2016'), on('2012', '2015'))).toBe(false);
    expect(same(on(null, null), on('2012', '2016'))).toBe(true);
  });

  it('takes a skill by its canonical name', () => {
    expect(same(skill('Golang'), skill('go', 'since 2019'))).toBe(true);
    expect(same(skill('C'), skill('C++'))).toBe(false);
  });

  it('takes a certification by name, when issuer and dates fit', () => {
    expect(same(certificate(), certificate({ issuer: 'Example Board', issued: '2022' }))).toBe(
      true,
    );
    expect(same(certificate({ issuer: 'Example Board' }), certificate({ issuer: 'Other' }))).toBe(
      false,
    );
    expect(same(certificate({ issued: '2019' }), certificate({ issued: '2022' }))).toBe(false);
    expect(same(certificate({ expires: '2024-01' }), certificate({ expires: '2027' }))).toBe(false);
  });

  it('takes a line only when it is the same text', () => {
    expect(same(line('Wrote a tool.'), line('wrote  a tool'))).toBe(true);
    expect(same(line('Wrote a tool'), line('Wrote the tool'))).toBe(false);
    expect(same(line('Wrote C'), line('Wrote C++'))).toBe(false);
  });

  it('takes an eligibility by its topic and text', () => {
    const may = (topic: Kind<'eligibility'>['topic'], statement: string): FactPayload => ({
      kind: 'eligibility',
      schemaVersion: 1,
      topic,
      statement,
    });
    expect(same(may('travel', 'Can travel.'), may('travel', 'can travel'))).toBe(true);
    expect(same(may('travel', 'Yes'), may('relocation', 'Yes'))).toBe(false);
  });

  it('never takes one kind for another', () => {
    expect(same(job(), project({ name: 'Engineer' }))).toBe(false);
  });
});

describe('filled', () => {
  const fill = (kept: FactPayload, other: FactPayload) => filled(kept, other, canonical);

  it('adds only what the kept one lacks, and overwrites nothing', () => {
    expect(
      fill(
        job({ period: { start: null, end: 'present' } }),
        job({
          employer: 'EXAMPLE WORKS',
          location: 'Springfield',
          period: { start: '2020', end: null },
        }),
      ),
    ).toEqual(job({ location: 'Springfield', period: { start: '2020', end: 'present' } }));
    expect(fill(job({ location: 'Springfield' }), job({ location: 'Remote' }))).toBeNull();
    expect(fill(job(), job({ period: { start: '2020', end: null } }))).toBeNull();
  });

  it('gives a school its start beside its graduation', () => {
    expect(fill(school(), school({ period: { start: '2012', end: '2016' } }))).toEqual(
      school({ period: { start: '2012', end: '2016' } }),
    );
    // the graduation that stands as a start is not moved on its own
    expect(
      fill(
        school({ period: { start: '2016', end: null } }),
        school({ period: { start: null, end: '2016' } }),
      ),
    ).toBeNull();
    expect(fill(school(), school({ field: 'Physics' }))).toEqual(school({ field: 'Physics' }));
  });

  it('adds a field that is written after a comma, and none where one is stated already', () => {
    const inside = school({ credential: 'Bachelor of Science, Physics' });
    expect(fill(school(), inside)).toEqual(school({ field: 'Physics' }));
    expect(fill(inside, school({ field: 'Physics' }))).toBeNull();
    expect(fill(school({ field: 'Physics' }), inside)).toBeNull();
    expect(
      fill(school(), school({ credential: 'Bachelor of Science, Honours', field: 'Physics' })),
    ).toEqual(school({ field: 'Honours, Physics' }));
    // ... but what abbreviates the credential is no field
    expect(fill(school(), school({ credential: 'Bachelor of Science - BS' }))).toBeNull();
  });

  it('adds the part of a field that the kept school lacks, where its field is free', () => {
    const credential = 'Bachelor of Science - BS, Data Studies';
    const period = { start: '2012', end: '2016' };
    const fuller = school({
      credential: 'Bachelor of Science, Data Studies',
      field: 'Applied Statistics',
    });
    const dated = school({ credential, period });
    expect(fill(dated, fuller)).toEqual(
      school({ credential, period, field: 'Applied Statistics' }),
    );
    // only the dates, where the field is taken
    expect(fill(fuller, dated)).toEqual({ ...fuller, period });
    const taken = school({ field: 'Data Studies' });
    expect(fill(taken, fuller)).toBeNull();
    // only what is lacking, of a list of parts
    expect(
      fill(
        school({ credential: 'Bachelor of Science, Honours' }),
        school({ field: 'Physics, Honours' }),
      ),
    ).toEqual(school({ credential: 'Bachelor of Science, Honours', field: 'Physics' }));
  });

  it('adds the link and dates of a project, the issuer of a certification and a skill’s detail', () => {
    const url = 'https://tool.example.org';
    expect(fill(project(), project({ url }))).toEqual(project({ url }));
    expect(fill(certificate(), certificate({ issuer: 'Example Board', issued: '2022' }))).toEqual(
      certificate({ issuer: 'Example Board', issued: '2022' }),
    );
    expect(fill(skill('Go'), skill('Golang', 'since 2019'))).toEqual(skill('Go', 'since 2019'));
  });

  it('gives a line the parts, skills and results that only its double has', () => {
    const metric = {
      id: '00000000-0000-4000-8000-000000000001',
      type: 'count' as const,
      lead: 'served',
      value: 40,
      atLeast: false,
      unit: null,
      what: 'teams',
      period: null,
    };
    expect(
      fill(
        line('Served 40 teams', { skills: ['Go'], object: 'teams' }),
        line('served 40 teams.', {
          action: 'served',
          object: 'other',
          skills: ['Golang', 'SQL'],
          metrics: [metric],
        }),
      ),
    ).toEqual(
      line('Served 40 teams', {
        action: 'served',
        object: 'teams',
        skills: ['Go', 'SQL'],
        metrics: [metric],
      }),
    );
    const has = line('Served 40 teams', { metrics: [{ ...metric, what: 'users' }] });
    expect(fill(has, line('Served 40 teams', { metrics: [metric] }))).toBeNull();
  });

  it('gives nothing where the two would not make a valid fact', () => {
    expect(
      fill(
        job({ period: { start: '2022', end: null } }),
        job({ period: { start: null, end: '2020' } }),
      ),
    ).toBeNull();
  });
});

let made = 0;
const live = (payload: FactPayload, containerId: string | null = null): LiveFact => {
  made += 1;
  return {
    factId: `f${made}`,
    kind: payload.kind,
    containerId,
    payloads: [payload],
    inUse: true,
    rejected: false,
  };
};
const ids = (groups: LiveFact[][]) => groups.map((group) => group.map(({ factId }) => factId));
const dated = (start: string | null) => job({ period: { start, end: null } });

describe('groupsOf', () => {
  it('groups three doubles of one job, and nothing else', () => {
    const [a, b, c, other] = [live(job()), live(job()), live(job()), live(job({ title: 'Lead' }))];

    expect(ids(groupsOf([a, other, b, c], canonical))).toEqual([[a.factId, b.factId, c.factId]]);
  });

  it('leaves out what fits two that don’t fit each other', () => {
    const [a, b, undated] = [live(dated('2015')), live(dated('2020')), live(dated(null))];

    expect(groupsOf([a, b, undated], canonical)).toEqual([]);

    const twin = live(dated('2015'));
    expect(ids(groupsOf([a, b, undated, twin], canonical))).toEqual([[a.factId, twin.factId]]);
  });

  it('takes lines only within one job or project', () => {
    const [a, b, c] = [
      live(line('Wrote a tool'), 'one'),
      live(line('Wrote a tool'), 'two'),
      live(line('Wrote a tool'), 'one'),
    ];
    const loose = [live(line('Wrote a tool')), live(line('Wrote a tool'))];

    expect(ids(groupsOf([a, b, c, ...loose], canonical))).toEqual([[a.factId, c.factId]]);
  });

  it('needs every version of both facts to be the same', () => {
    const edited = { ...live(job()), payloads: [job(), job({ title: 'Lead' })] };

    expect(groupsOf([edited, live(job())], canonical)).toEqual([]);
  });
});

describe('matchesOf', () => {
  it('gives the facts that say the same, in their order', () => {
    const [a, b] = [live(job()), live(job())];

    expect(matchesOf(job(), [live(job({ title: 'Lead' })), a, b], canonical)).toEqual([a, b]);
    expect(matchesOf(job({ title: 'Other' }), [a, b], canonical)).toEqual([]);
  });

  it('gives none when it fits facts that don’t fit each other', () => {
    expect(matchesOf(dated(null), [live(dated('2015')), live(dated('2020'))], canonical)).toEqual(
      [],
    );
  });
});

describe('liveFacts', () => {
  const revision = (
    id: string,
    payload: FactPayload,
    status: FactRevisionResponse['status'],
  ): FactRevisionResponse => ({
    id,
    number: 1,
    payload,
    source: { kind: 'manual' },
    status,
    note: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  const fact = (id: string, fields: Partial<FactResponse>): FactResponse => ({
    id,
    kind: 'employment',
    containerId: 'c',
    status: 'active',
    current: null,
    newest: revision(`r-${id}`, job(), 'pending'),
    ...fields,
  });

  it('leaves out what is retired, and puts what is in use before what waits and what was rejected', () => {
    const rejected = revision('r1', job(), 'rejected');
    const used = revision('r2', job(), 'approved');
    const edited = revision('r3', job({ title: 'Lead' }), 'pending');

    const facts = liveFacts({
      containers: [],
      facts: [
        fact('rejected', { newest: rejected }),
        fact('pending', {}),
        fact('retired', { status: 'retired' }),
        fact('edited', { current: used, newest: edited }),
      ],
    });

    expect(facts.map(({ factId }) => factId)).toEqual(['edited', 'pending', 'rejected']);
    expect(facts.map(({ inUse, rejected: no }) => [inUse, no])).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
    expect(facts[0]!.payloads).toEqual([used.payload, edited.payload]);
    expect(facts[1]!.payloads).toHaveLength(1);
    expect(facts[2]!.payloads).toEqual([rejected.payload]);
  });
});
