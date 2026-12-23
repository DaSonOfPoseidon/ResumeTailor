import { randomUUID } from 'node:crypto';
import type { FactPayload, Metric, ResumeEntry, Unit } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { checkEntry, checkUnit } from './code-checks.js';

const now = new Date('2026-12-23T00:00:00Z');
const skills = [
  { canonical: 'TypeScript', synonyms: ['TS'] },
  { canonical: 'JavaScript', synonyms: ['JS'] },
  { canonical: 'Kubernetes', synonyms: ['K8s'] },
  { canonical: 'Go', synonyms: ['Golang'] },
  { canonical: 'React', synonyms: [] },
  { canonical: 'Java', synonyms: [] },
  { canonical: 'C', synonyms: [] },
  { canonical: 'C++', synonyms: [] },
  { canonical: 'C#', synonyms: [] },
  { canonical: '.NET', synonyms: [] },
  { canonical: 'R', synonyms: [] },
  { canonical: 'Node.js', synonyms: ['Node'] },
  { canonical: 'Excel', synonyms: [] },
  { canonical: 'Spring', synonyms: [] },
  { canonical: 'Spring Boot', synonyms: [] },
];

const [job, otherJob, school] = [randomUUID(), randomUUID(), randomUUID()];
const fact = (containerId: string | null, payload: FactPayload): ApprovedFact => ({
  factId: randomUUID(),
  revisionId: randomUUID(),
  containerId,
  payload,
});
const metric = (
  value: number,
  unit: string | null,
  direction: Metric['direction'],
  subject: string | null,
): Metric => ({ id: randomUUID(), value, unit, direction, subject, period: null, scope: null });
const did = (
  text: string,
  metrics: Metric[] = [],
  used: string[] = [],
  containerId: string | null = job,
) =>
  fact(containerId, {
    kind: 'accomplishment',
    schemaVersion: 1,
    text,
    skills: used,
    period: null,
    metrics,
  });
const employment = (
  containerId: string,
  employer: string | null,
  title: string | null,
  start: string | null,
  end: string | null,
) =>
  fact(containerId, {
    kind: 'employment',
    schemaVersion: 1,
    employer,
    title,
    location: null,
    period: { start, end },
  });
const certification = (name: string, issued: string | null, expires: string | null) =>
  fact(null, { kind: 'certification', schemaVersion: 1, name, issuer: null, issued, expires });

const here = employment(job, 'Example Works Inc.', 'Software Engineer', '2018-03', 'present');
const there = employment(otherJob, 'Northwind Labs', 'Engineering Manager', '2012', '2015');
const studied = fact(school, {
  kind: 'education',
  schemaVersion: 1,
  institution: 'Sample State University',
  credential: 'Bachelor of Science',
  field: 'Physics',
  period: { start: '2008', end: '2012' },
});
const latency = metric(30, '%', 'decrease', 'page load latency');
const throughput = metric(30, '%', 'increase', 'request throughput');
const users = metric(1200, 'users', 'absolute', 'active users');
const uptime = metric(99.9, '%', 'absolute', 'uptime');
const conversion = metric(20, '%', 'increase', 'signup conversion');
const speed = metric(2, 'x', 'increase', 'build throughput');
const saved = metric(1200, 'USD', 'decrease', 'hosting cost');
const work = did(
  'Contributed to faster pages in TypeScript',
  [latency, throughput, users, uptime, conversion, speed, saved],
  ['TypeScript'],
);
const facts = [here, there, studied, work];

type Ref = [quote: string, of?: Metric, from?: ApprovedFact];
const unit = (text: string, refs: Ref[] = [], evidence: ApprovedFact[] = [work]): Unit => ({
  id: randomUUID(),
  revision: 1,
  kind: 'bullet',
  text,
  supportingFactRevisionIds: evidence.map(({ revisionId }) => revisionId),
  metricRefs: refs.map(([quote, of = latency, from = work]) => ({
    quote,
    factRevisionId: from.revisionId,
    metricId: of.id,
  })),
});
const check = (
  text: string,
  refs: Ref[] = [],
  evidence: ApprovedFact[] = [work],
  all: ApprovedFact[] = facts,
) => checkUnit(unit(text, refs, evidence), all, skills, now);
const codes = (...args: Parameters<typeof check>) => check(...args).map(({ code }) => code);

describe('evidence_invalid', () => {
  it('passes a unit with approved evidence', () => {
    expect(check('Wrote TypeScript for the pages')).toEqual([]);
  });

  it('refuses a unit without evidence, and a retired or pending fact', () => {
    expect(codes('Wrote pages', [], [])).toEqual(['evidence_invalid']);
    // a retired or pending fact is not among the approved ones
    const gone = did('Wrote pages');
    expect(check('Wrote pages', [], [work, gone])).toMatchObject([
      { code: 'evidence_invalid', severity: 'error', quote: null },
    ]);
  });

  it('refuses a certification that has expired or is not yet issued', () => {
    const held = certification('Certified Cloud Practitioner', '2024-01', '2027-01');
    const over = certification('Certified Cloud Practitioner', '2020-01', '2023-01');
    const later = certification('Certified Cloud Practitioner', '2027-03', null);
    const text = 'Certified Cloud Practitioner';
    expect(codes(text, [], [held], [held])).toEqual([]);
    expect(codes(text, [], [over], [over])).toContain('evidence_invalid');
    expect(codes(text, [], [later], [later])).toContain('evidence_invalid');
  });

  it('refuses a metric reference that the evidence does not carry', () => {
    const other = did('Cut page load latency', [metric(30, '%', 'decrease', 'latency')]);
    const all = [...facts, other];
    const text = 'Cut page load latency by 30%';
    expect(codes(text, [['30%']], [work], all)).toEqual([]);
    for (const bad of [
      ['30%', latency, other],
      ['30%', metric(30, '%', 'decrease', 'latency')],
      ['31%', latency],
    ] as Ref[]) {
      expect(codes(text, [bad], [work], all)).toEqual(['evidence_invalid', 'number_unreferenced']);
    }
  });
});

describe('number_unreferenced', () => {
  it.each([
    'Cut page load latency by 30%',
    'Cut page load latency by thirty percent',
    'Cut page load latency to 1.5s',
    'Kept a 24/7 rota',
    'Halved page load latency',
    'Served thousands of users',
    'Cut page load latency by a third',
    'Cut page load latency by one-third',
    'Cut page load latency by two thirds',
    'Cut page load latency to zero',
    'A decade of building pages',
    'Decades of building pages',
    'Migrated the 2024 legacy servers',
    'resulting in 2000 paying customers',
  ])('refuses an amount without a reference: %j', (text) => {
    expect(codes(text)).toEqual(['number_unreferenced']);
  });

  it('wants a reference for each amount', () => {
    expect(check('Cut page load latency by 30% for 1,200 active users', [['30%']])).toMatchObject([
      { code: 'number_unreferenced', quote: '1,200' },
    ]);
    expect(
      codes('Cut page load latency by 30% for 1,200 active users', [
        ['30%'],
        ['1,200 active users', users],
      ]),
    ).toEqual([]);
  });

  it.each([
    'Shipped the editor in 2021',
    'Shipped the editor in March 2018',
    'Shipped the editor in Q3 2021',
    'Ran the editor 2019-2021',
    'Ran the editor since 2019',
    '8 years of experience',
    'Wrote one of the first editors',
    'Watched p95 and p99 in 1:1 reviews',
    'Shipped zero-downtime deploys with a third-party tool',
  ])('takes a date or a length of time that the evidence has: %j', (text) => {
    expect(codes(text)).toEqual([]);
  });

  it.each([
    'Shipped the editor in 2017',
    'Shipped the editor in February 2018',
    'Shipped the editor in 2027',
    'Ran the editor 2016-2021',
    '9 years of experience',
    'Cut review time by 2 months',
    'Built editors for over 8 years',
    'Worked on a 5-year contract',
    'Retained audit logs for 7 years',
    'Signed the client for 5 years',
    'Eliminated 2 months of manual testing',
    'Trimmed 2 months in lead time',
    'Slashed 2 months with automation',
    'Delivered with 2 months to spare',
  ])('refuses one that it does not have: %j', (text) => {
    expect(codes(text)).toEqual(['number_unreferenced']);
  });

  it.each([
    'from 2013 to present',
    '2013 to the present',
    'from March 2013 to now',
    '2013 onwards',
    'since early 2013',
    'since 2013-03',
    'since Q3 2013',
    'since March 3, 2013',
    'since the summer of 2013',
    'since 03/2013',
    '2013-present',
    'from 2013 through present',
    '2013 thru today',
    '2013 up to now',
    '2013 - ongoing',
    '2013 and continuing',
    'from 2013 to this day',
    'between 2013 and now',
    'from 2013 on',
  ])('does not take a job that has ended as going on: %j', (when) => {
    const ran = did('Ran the editor', [], [], otherJob);
    const all = [there, ran];
    expect(codes(`Ran the editor ${when}`, [], [ran], all)).toEqual(['number_unreferenced']);
  });

  it.each(['from 2019 to present', 'since early 2019', 'since Q3 2019', '2019 onwards'])(
    'takes a job that goes on: %j',
    (when) => {
      expect(codes(`Ran the editor ${when}`)).toEqual([]);
    },
  );

  it.each([
    'February 2018-2021',
    'Feb 2018 - 2021',
    'Q1 2017-2021',
    'Jan-Jun 2018',
    'early 2018',
    'the start of 2018',
    'March and November 2018',
    'Q1-Q4 2018',
  ])('keeps the month or part of a year that is written: %j', (when) => {
    const late = employment(job, 'Example Works', null, '2018-09', 'present');
    const ran = did('Ran the editor');
    expect(codes(`Ran the editor ${when}`, [], [ran], [late, ran])).toContain(
      'number_unreferenced',
    );
  });

  it('knows nothing of a time that the fact does not state', () => {
    const vague = employment(otherJob, 'Northwind Labs', null, '2012', null);
    const old = did('Ran the editor', [], [], otherJob);
    const at = (text: string) => codes(text, [], [old], [vague, old]);
    expect(at('Ran the editor in 2012')).toEqual([]);
    expect(at('Ran the editor in 2013')).toEqual(['number_unreferenced']);
    expect(at('Ran the editor since 2012')).toEqual(['number_unreferenced']);
    expect(at('Ran the editor for 2 years')).toEqual(['number_unreferenced']);
  });

  it.each([
    "8+ years' professional experience",
    'Over 8 years of hands-on industry experience',
    '8 years of TypeScript experience',
    '8 years of professional TypeScript experience',
    '8 years of experience with TypeScript',
    '8 years of experience using TypeScript and JavaScript.',
    'With over 8 years of TypeScript experience',
    'Software Engineer with 8 years of experience, mainly in TypeScript.',
    'software engineer with over 8 years of experience (TypeScript).',
    'Software Engineer with 8 years of experience - including TypeScript',
    'Builds editors. With 8 years of experience.',
    '8 years of experience, with TypeScript',
    '8 years of experience. Builds web applications.',
    '8 years of experience: TypeScript.',
    '8 years of experience (TypeScript); builds editors',
    '8 years of experience; a builder of editors',
  ])('takes a length of experience that the dates show: %j', (text) => {
    const own = did('Built editors in TypeScript and JavaScript', [], ['TypeScript', 'JavaScript']);
    expect(codes(text, [], [work, own], [...facts, own])).toEqual([]);
  });

  it.each([
    '8 years of experience building editors',
    '8 years of experience leading teams',
    '8 years of experience working in payments',
    '8 years of experience as a Software Engineer',
    '8 years of experience at Example Works',
    '8 years of experience in software development',
    '8 years of software development experience',
    '8 years of experience with TypeScript in production',
    '8 years of experience with TypeScript since 2019',
    '8 years of experience with TypeScript, embedded systems',
    '8 years of experience, mainly payments',
    '8 years of experience, including in payments',
    '8 years of experience - in payments',
    '8 years of experience (in payments)',
    '8 years of experience (TypeScript) building editors',
    '(8 years of experience) in payments',
    '8 years of experience-led design',
    '8 years of experience!',
    '8 years of experience and payments',
    '8 years of experience with TypeScript at Example Works',
    '8 years of experience with TypeScript, building editors',
    '8 years of experience across TypeScript in production',
    '8 years of experience as an Engineering Manager',
    '8 years of experience, working in payments',
    '8 years of experience, building services',
    '8 years of experience: editors and their tests',
    '8 years of experience - a builder of editors',
    '8 years of experience (2019-present)',
    '8 years of experience with TypeScript - building editors',
    '8 years of experience,',
    'Mentored engineers with 8 years of experience',
    'Mentored interns with 5 years of experience.',
    'Hired engineers with 5 years of experience.',
    'Payments engineer with 8 years of experience',
    'Mentored a Software Engineer with 8 years of experience',
    'Led a team averaging 8 years of experience',
    'Builds editors; 8 years of experience.',
    'Developer (8 years of experience).',
    'Hired peers, e.g. 8 years of experience.',
  ])('needs a metric for anything more than a length of experience: %j', (text) => {
    expect(codes(text)).toContain('number_unreferenced');
  });

  it('says how a length of experience can pass', () => {
    const [result] = check('8 years of experience building editors');
    expect(result!.message).toContain(
      'a sentence that starts with it (or with "<job title> with")',
    );
  });

  it('takes the longer of two skill names', () => {
    const own = did('Built services with Spring Boot', [], ['Spring Boot']);
    expect(codes('8 years of Spring Boot experience', [], [work, own], [...facts, own])).toEqual(
      [],
    );
  });

  it.each([
    '8 years of payments experience',
    '8 years of experience in payments',
    '8 years of experience with TypeScript and payments',
    'Over the past 3 years of experience',
    '8 years of experience across payments',
    '8 years of experience on embedded systems',
    '8 years of experience for banks',
    '8 years of experience with TypeScript and distributed systems',
    '8 years of experience with TypeScript, embedded systems',
    '8 years of experience with TypeScript in payments',
    '8 years of experience as a payments architect',
    '8 years of experience at Initech',
  ])('cannot check an experience in something it does not know: %j', (text) => {
    expect(codes(text)).toEqual(['number_unreferenced']);
  });

  it.each([
    '8 years of Kubernetes experience',
    '8 years of experience with Kubernetes',
    '8 years of TypeScript and Kubernetes experience',
    '8 years of experience building Kubernetes tools',
  ])('counts only the facts that name the skill: %j', (text) => {
    const recent = fact(job, {
      kind: 'accomplishment',
      schemaVersion: 1,
      text: 'Ran the Kubernetes clusters',
      skills: ['K8s'],
      period: { start: '2026-01', end: 'present' },
      metrics: [],
    });
    const all = [...facts, recent];
    const at = (claim: string) => codes(claim, [], [work, recent], all);
    expect(at(text)).toEqual(['number_unreferenced']);
    expect(at('8 years of experience')).toEqual([]);
    expect(at('11 months of Kubernetes experience')).toEqual([]);
  });

  it('reads a skill with a dot in its name in a length of experience', () => {
    const own = did('Ran the Node.js services', [], ['Node.js', 'TypeScript']);
    const at = (text: string) => codes(text, [], [work, own], [...facts, own]);
    for (const text of [
      '8 years of Node.js experience',
      '8 years of experience with Node.js and TypeScript.',
      '8 years of experience with TypeScript. Built services',
    ]) {
      expect(at(text), text).toEqual([]);
    }
    expect(at('8 years of experience with Node.js and payments')).toEqual(['number_unreferenced']);
  });

  it('takes a certificate to hold from its issue to its expiry', () => {
    const held = certification('Certified Cloud Practitioner', '2024-01', '2027-01');
    const at = (text: string, cert = held) => codes(text, [], [cert], [cert]);
    for (const text of ['valid until 2027', '2024-2027', 'since 2024', 'held in 2025']) {
      expect(at(`Certified Cloud Practitioner, ${text}`), text).toEqual([]);
    }
    expect(at('Certified Cloud Practitioner, valid until 2028')).toEqual(['number_unreferenced']);
    const open = certification('Certified Cloud Practitioner', '2024-01', null);
    expect(at('Certified Cloud Practitioner, 2024', open)).toEqual([]);
    expect(at('Certified Cloud Practitioner, valid until 2027', open)).toEqual([
      'number_unreferenced',
    ]);
  });

  it('keeps to the dates of an accomplishment that has its own', () => {
    const rewrite = fact(job, {
      kind: 'accomplishment',
      schemaVersion: 1,
      text: 'Rewrote the editor',
      skills: [],
      period: { start: '2020', end: '2020' },
      metrics: [],
    });
    const at = (text: string) => codes(text, [], [rewrite], [...facts, rewrite]);
    expect(at('Rewrote the editor in 2020')).toEqual([]);
    expect(at('Rewrote the editor in 2021')).toEqual(['number_unreferenced']);
  });

  it('says each thing once', () => {
    expect(check('Cut it by 40% and by 40%', [], [work, work])).toHaveLength(1);
  });

  it('takes digits in a name of the evidence', () => {
    const moved = did('Moved files to S3 and Office 365 with Python 3', [], ['Python 3']);
    const all = [...facts, moved];
    expect(codes('Moved S3, Office 365 and Python 3 work', [], [moved], all)).toEqual([]);
    expect(codes('Moved EC2 work', [], [moved], all)).toEqual(['number_unreferenced']);
  });
});

describe('metric_mismatch', () => {
  const mismatch = ['metric_mismatch'];

  it.each<[string, Metric, string]>([
    ['Raised signup conversion by 20%', conversion, '20%'],
    ['Raised signup conversion by 20 percent', conversion, '20 percent'],
    ['Signup conversion up twenty percent', conversion, 'twenty percent'],
    ['Cut page load latency by 30%', latency, '30%'],
    ['30% lower page load latency', latency, '30%'],
    ['Delivered a 30% reduction in latency', latency, '30%'],
    ['Cut page loads and the latency of search by 30%', latency, '30%'],
    ['Grew request throughput 30%', throughput, '30%'],
    ['Served 1,200 active users', users, '1,200'],
    ['Served 1.2k active users', users, '1.2k'],
    ['Kept 99.9% uptime', uptime, '99.9%'],
    ['Improved uptime to 99.9%', uptime, '99.9%'],
    ['Doubled build throughput', speed, 'Doubled'],
    ['Made 2x the build throughput', speed, '2x'],
    ['Saved $1.2k in hosting cost', saved, '$1.2k'],
    ['Cut latency by 30%, from a slow start', latency, '30%'],
    ['Built pages used by 1,200 active users', users, '1,200'],
    ['Made page load latency 30% lower', latency, '30%'],
    ['Page load latency: down 30%', latency, '30%'],
    ['Cut hosting costs for 1,200 active users', users, '1,200'],
    ['Cut the number of active users to 1,200', users, '1,200'],
    ['Reduced load on 1,200 active users', users, '1,200'],
    ['Improved page load latency by 30%', latency, '30%'],
  ])('passes %j', (text, of, quote) => {
    expect(check(text, [[quote, of]])).toEqual([]);
  });

  it.each<[string, Metric, string]>([
    // 20% written as 40%
    ['Raised signup conversion by 40%', conversion, '40%'],
    // +30% throughput written as a cut of latency
    ['Cut latency 30%', throughput, '30%'],
    ['Cut request throughput by 30%', throughput, '30%'],
    ['Raised page load latency by 30%', latency, '30%'],
    ['Cut page load latency to 30%', latency, '30%'],
    ['Increased uptime by 99.9%', uptime, '99.9%'],
    ['Delivered a 99.9% improvement in uptime', uptime, '99.9%'],
    ['Increased uptime 99.9%', uptime, '99.9%'],
    ['Cut build costs by 30%', latency, '30%'],
    ['Cut build time by 30%', latency, '30%'],
    ['Cut costs 30% and improved page load latency', latency, '30%'],
    ['Served 1,200 servers', users, '1,200'],
    ['Served $1,200 active users', users, '$1,200'],
    ['Saved $1.2M in hosting cost', saved, '$1.2M'],
    ['Cut 1,200 active users', users, '1,200'],
    ['Eliminated 1,200 active users', users, '1,200'],
    ['Removed all 1,200 active users', users, '1,200'],
    ['1,200 active users removed', users, '1,200'],
    ['Reduced uptime 99.9%', uptime, '99.9%'],
    // a level, and the metric is a change
    ['Achieved 30% request throughput', throughput, '30%'],
    ['Request throughput of 30%', throughput, '30%'],
  ])('refuses %j', (text, of, quote) => {
    expect(codes(text, [[quote, of]])).toEqual(mismatch);
  });

  it('reads a part of a million as that part', () => {
    const served = metric(500_000, 'users', 'absolute', 'active users');
    const many = metric(1_000_000, 'users', 'absolute', 'active users');
    const own = did('Served active users', [served, many]);
    const at = (text: string, quote: string, of: Metric) =>
      codes(text, [[quote, of, own]], [own], [...facts, own]);
    expect(at('Served half a million active users', 'half a million', served)).toEqual([]);
    expect(at('Served half a million active users', 'half a million', many)).toEqual(mismatch);
    expect(at('Served a quarter of a million active users', 'a million', many)).toEqual(mismatch);
  });

  it('takes a level that was reached by removing, and counts of what was added', () => {
    const removed = metric(300, null, 'absolute', 'manual steps');
    const tests = metric(40, null, 'absolute', 'tests');
    const own = did('Removed 300 manual steps and wrote tests', [removed, tests]);
    const at = (text: string, quote: string, of: Metric) =>
      codes(text, [[quote, of, own]], [own], [...facts, own]);
    expect(at('300 manual steps removed', '300', removed)).toEqual([]);
    expect(at('Removed 300 manual steps', '300', removed)).toEqual([]);
    expect(at('Added 40 tests', '40', tests)).toEqual([]);
  });

  it('looks at each use of a number', () => {
    expect(codes('Cut page load latency by 30% and cut costs by 30%', [['30%']])).toEqual(mismatch);
    expect(
      codes('Cut page load latency by 30% and grew request throughput by 30%', [
        ['30%'],
        ['30%', throughput],
      ]),
    ).toEqual([]);
  });

  it('knows what a metric measures by the fact when it has no subject', () => {
    const bare = metric(30, '%', 'decrease', null);
    const fix = did('Sped up the invoice export', [bare]);
    const all = [...facts, fix];
    expect(codes('Cut invoice export time by 30%', [['30%', bare, fix]], [fix], all)).toEqual([]);
    expect(codes('Cut memory use by 30%', [['30%', bare, fix]], [fix], all)).toEqual(mismatch);
  });

  it('takes no number or unit word for the thing that was measured', () => {
    for (const [text, value] of [
      ['Cut it by 30%', '30%'],
      ['Cut it by thirty percent', 'thirty percent'],
      ['Cut it by 30 percent', '30 percent'],
      ['Improved it by 30%', '30%'],
      ['Made it 30% lower', '30%'],
    ]) {
      const bare = metric(30, '%', 'decrease', null);
      const fix = did(text!, [bare]);
      const claim = `${text!.split(' ')[0]} memory use by ${value}`;
      expect(codes(claim, [[value!, bare, fix]], [fix], [...facts, fix]), text).toEqual(mismatch);
    }
    const percent = metric(30, 'percent', 'decrease', 'page load latency');
    const own = did('Cut page load latency', [percent]);
    const all = [...facts, own];
    expect(
      codes('Cut memory use by 30 percent', [['30 percent', percent, own]], [own], all),
    ).toEqual(mismatch);
    const hours = metric(3, 'hours', 'decrease', 'release work');
    const released = did('Cut release work', [hours]);
    expect(
      codes(
        'Cut review by 3 hours',
        [['3 hours', hours, released]],
        [released],
        [...facts, released],
      ),
    ).toEqual(mismatch);
  });

  it.each([
    'Made page loads 30% slower in latency',
    'Made page load latency 30% worse',
    'Made page load latency 30% longer',
    'Made page load latency 30% larger',
  ])('refuses a comparison that says the opposite: %j', (text) => {
    expect(codes(text, [['30%']])).toEqual(mismatch);
  });

  it.each(['Made page loads 30% faster', 'Made page load latency 30% shorter'])(
    'takes a comparison that says the same: %j',
    (text) => {
      expect(codes(text, [['30%']])).toEqual([]);
    },
  );

  it('takes "faster" and "cheaper" only for what has a speed or a price', () => {
    const spend = metric(30, '%', 'decrease', 'build costs');
    const own = did('Cut build costs', [spend]);
    const at = (text: string) => codes(text, [['30%', spend, own]], [own], [...facts, own]);
    expect(at('Made builds 30% cheaper')).toEqual([]);
    expect(at('Made builds 30% faster')).toEqual(mismatch);
    expect(codes('Made page loads 30% cheaper', [['30%']])).toEqual(mismatch);
  });

  it.each(['5MM', '5mn', '5 MM', '5us', '5 grand in'])(
    'does not read %j as the bare number',
    (written) => {
      const served = metric(5, 'users', 'absolute', 'active users');
      const own = did('Served active users', [served]);
      const all = [...facts, own];
      expect(
        codes(`Served ${written} active users`, [[written, served, own]], [own], all),
      ).toContain('metric_mismatch');
    },
  );

  it('takes a unit that is written onto its number', () => {
    const frames = metric(60, 'fps', 'absolute', 'frame rate');
    const own = did('Held the frame rate', [frames]);
    const all = [...facts, own];
    expect(codes('Held a frame rate of 60fps', [['60fps', frames, own]], [own], all)).toEqual([]);
  });

  it('knows a subject by another name of its skill', () => {
    const pods = metric(30, '%', 'decrease', 'Kubernetes spend');
    const tuned = did('Tuned Kubernetes', [pods], ['Kubernetes']);
    const all = [...facts, tuned];
    expect(codes('Cut K8s bills by 30%', [['30%', pods, tuned]], [tuned], all)).toEqual([]);
  });
});

describe('name_mismatch', () => {
  it.each([
    'Built tools at Example Works',
    'Built tools as a Software Engineer at Example Works Inc.',
    'Worked with managers and engineers',
  ])('takes the names of the evidence and of its job: %j', (text) => {
    expect(codes(text)).toEqual([]);
  });

  it.each([
    'Built tools at Northwind Labs',
    'Built tools as an Engineering Manager',
    'Studied at Sample State University',
    'Holds a Bachelor of Science',
  ])('refuses a name of another part of the record: %j', (text) => {
    expect(codes(text)).toEqual(['name_mismatch']);
    expect(codes(text, [], [work, there, studied])).toEqual([]);
  });

  it.each([
    ['Google', 'Google Cloud', 'Moved services to Google Cloud'],
    ['Microsoft', 'Microsoft SQL Server', 'Tuned Microsoft SQL Server'],
    ['Salesforce', 'Salesforce', 'Built Salesforce integrations'],
  ])('takes %s as part of the skill %s that the evidence has', (employer, used, text) => {
    const elsewhere = employment(otherJob, employer, 'Analyst', '2012', '2015');
    const own = did('Ran the services', [], [used]);
    const bare = did('Ran the services');
    const all = [here, elsewhere, own, bare];
    expect(codes(text, [], [own], all)).toEqual([]);
    expect(codes(text, [], [bare], all)).toContain('name_mismatch');
    // "at" and "for" name the employer, whatever the skills are
    expect(codes(`Ran services at ${used}`, [], [own], all)).toContain('name_mismatch');
    expect(codes(`Ran services for ${employer}`, [], [own], all)).toContain('name_mismatch');
  });

  it('takes a longer name of the evidence that holds another one', () => {
    const senior = employment(job, 'Example Works', 'Senior Software Engineer', '2018', 'present');
    const junior = employment(otherJob, 'Northwind Labs', 'Software Engineer', '2012', '2015');
    const all = [senior, junior, work];
    expect(codes('Hired as Senior Software Engineer', [], [work], all)).toEqual([]);
  });
});

describe('skill_unsupported', () => {
  const made = (text: string, used: string[] = []) => {
    const own = did(text, [], used);
    return (claim: string) => codes(claim, [], [own], [...facts, own]);
  };

  it('refuses an added technology, and takes synonyms', () => {
    expect(check('Wrote TypeScript and Kubernetes tools')).toMatchObject([
      { code: 'skill_unsupported', severity: 'error', quote: 'Kubernetes' },
    ]);
    expect(codes('Wrote TS tools')).toEqual([]);
    expect(made('Ran the K8s clusters')('Ran Kubernetes clusters')).toEqual([]);
    expect(made('Ran clusters', ['k8s'])('Ran Kubernetes clusters')).toEqual([]);
  });

  it('knows the skills that only the record names', () => {
    const other = did('Tuned queries', [], ['PostgreSQL'], otherJob);
    expect(codes('Tuned PostgreSQL', [], [work], [...facts, other])).toEqual(['skill_unsupported']);
  });

  it.each([
    ['JavaScript', 'Java'],
    ['C++', 'C'],
    ['C#', 'C'],
    ['C', 'C++'],
    ['Node.js', 'JS'],
    ['Spring Boot', 'Java'],
  ])('does not take %s for %s', (has, claimed) => {
    expect(made(`Wrote ${has} services`)(`Wrote ${claimed} services`)).toEqual([
      'skill_unsupported',
    ]);
  });

  it.each([
    ['C++', 'Wrote C++, fast'],
    ['.NET', '.NET services'],
    ['Spring Boot', 'Wrote Spring services'],
    ['Java', 'Java+Spring Boot services'],
  ])('finds %s in %j', (has, claim) => {
    expect(made(`Wrote ${has} and Spring Boot services`)(claim)).toEqual([]);
  });

  it.each(['(Go)', 'Go.', 'services in Go', 'Go, mostly'])('finds a skill in %j', (claim) => {
    expect(codes(claim)).toEqual(['skill_unsupported']);
  });

  it.each([
    'Helped the team go faster and excel',
    'Owned the go-to-market pages and R&D tools',
    'Ran the Spring 2021 intake',
    'Shipped the react to feedback loop',
  ])('takes everyday words as they are: %j', (claim) => {
    expect(codes(claim).filter((code) => code === 'skill_unsupported')).toEqual([]);
  });

  it.each(['Go-based', 'C#-based', 'JS-heavy', 'R-based', 'C-based'])(
    'finds a short skill in %j',
    (claim) => {
      expect(codes(`Wrote ${claim} services`)).toEqual(['skill_unsupported']);
    },
  );

  it.each(['C-level reviews', 'a C-suite deck', 'Go-to-market plans', 'the Go-live checklist'])(
    'does not take %j for a language',
    (claim) => {
      expect(codes(`Owned ${claim}`).filter((code) => code === 'skill_unsupported')).toEqual([]);
    },
  );

  it('does not read an employer as a technology', () => {
    const at = employment(job, 'Oracle', 'Analyst', '2018', 'present');
    const own = did('Built reports');
    const all = [at, own, did('Tuned it', [], ['Oracle'], null)];
    expect(codes('Built reports at Oracle', [], [own], all)).toEqual([]);
    expect(codes('Tuned Oracle reports', [], [own], all)).toEqual(['skill_unsupported']);
  });

  it('works without a dictionary and without facts', () => {
    expect(checkUnit(unit('Wrote code', [], []), [], [], now)).toMatchObject([
      { code: 'evidence_invalid' },
    ]);
  });
});

describe('strong_verb', () => {
  it('warns where "contributed" became "led"', () => {
    expect(check('Led faster pages in TypeScript')).toEqual([
      {
        code: 'strong_verb',
        severity: 'warning',
        quote: 'Led',
        message: expect.any(String),
      },
    ]);
    expect(codes('Contributed to faster pages in TypeScript')).toEqual([]);
  });

  it.each([
    'Owned the pages',
    'Architected the pages',
    'Drove the redesign',
    'Spearheaded the pages',
    'Managing the pages',
    'Helped lead the redesign',
    'Set out to own the pages',
  ])('warns about %j', (text) => {
    expect(codes(text)).toEqual(['strong_verb']);
  });

  it.each([
    'A fix that led to faster pages',
    'Built data-driven pages for a leading shop',
    'Fixed lead capture on our own pages and found bugs',
  ])('does not warn about %j', (text) => {
    expect(codes(text)).toEqual([]);
  });

  it('takes the same verb in the evidence, or a title that backs it', () => {
    const own = did('Led the migration');
    expect(codes('Leading the migration', [], [own], [...facts, own])).toEqual([]);
    const managed = did('Ran the team', [], [], otherJob);
    expect(codes('Managed and led the team', [], [managed], [...facts, managed])).toEqual([]);
  });
});

describe('edge cases', () => {
  it.each(['', '   \n '])('finds nothing in %j', (text) => {
    expect(codes(text)).toEqual([]);
  });

  it('reads an amount that a line break splits', () => {
    expect(codes('Cut page load latency by 30\n%', [['30 %']])).toEqual([]);
    expect(codes('Cut page load latency by\n30%', [['by 30%']])).toEqual([]);
  });

  it('runs in linear time on hostile text', () => {
    const size = 200_000;
    for (const part of [
      '30% ',
      '1,200 and ',
      'and cut ',
      ', ',
      'Example Works ',
      'Go ',
      'led to ',
      '2021 ',
    ]) {
      const text = part.repeat(Math.ceil(size / part.length)).slice(0, size);
      const started = performance.now();
      check(text, [['30%'], ['1,200', users]]);
      expect(performance.now() - started, JSON.stringify(part)).toBeLessThan(5000);
    }
  });
});

describe('checkEntry', () => {
  const entry = (part: Partial<ResumeEntry> = {}): ResumeEntry => ({
    id: randomUUID(),
    containerId: job,
    title: 'Software Engineer',
    org: 'Example Works Inc.',
    dates: { start: '2018-03', end: 'present' },
    units: [],
    ...part,
  });

  it('passes the heading of the approved fact', () => {
    expect(checkEntry(entry(), facts)).toEqual([]);
    const degree = entry({
      containerId: school,
      title: 'Bachelor of Science, Physics',
      org: 'Sample State University',
      dates: { start: '2008', end: '2012' },
    });
    expect(checkEntry(degree, facts)).toEqual([]);
  });

  it.each<[string, Partial<ResumeEntry>]>([
    ['title', { title: 'Senior Software Engineer' }],
    ['organisation', { org: 'Northwind Labs' }],
    ['start', { dates: { start: '2017-03', end: 'present' } }],
    ['end', { dates: { start: '2018-03', end: '2025' } }],
    ['missing dates', { dates: null }],
  ])('refuses a wrong %s', (_, part) => {
    expect(checkEntry(entry(part), facts)).toMatchObject([
      { code: 'name_mismatch', severity: 'error' },
    ]);
  });

  it('takes no heading that no fact gives', () => {
    const bare = { containerId: null, title: null, org: null, dates: null };
    expect(checkEntry(entry(bare), facts)).toEqual([]);
    expect(checkEntry(entry({ containerId: null }), facts)).toHaveLength(3);
    expect(checkEntry(entry({ containerId: randomUUID() }), facts)).toHaveLength(3);
  });

  it('matches an entry whose fact leaves things out', () => {
    const vague = employment(job, 'Example Works', null, null, null);
    const part = { title: null, org: 'Example Works', dates: null };
    expect(checkEntry(entry(part), [vague])).toEqual([]);
    expect(checkEntry(entry({ ...part, dates: { start: null, end: null } }), [vague])).toEqual([]);
    expect(checkEntry(entry({ ...part, title: 'Engineer' }), [vague])).toHaveLength(1);
  });
});
