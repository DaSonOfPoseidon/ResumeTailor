import { randomUUID } from 'node:crypto';
import {
  type FactPayload,
  type Metric,
  type ResumeEntry,
  type Unit,
  wordingsOf,
} from '@resumetailor/shared';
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
type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;
const change = (
  direction: 'increase' | 'decrease',
  subject: string,
  by: number,
  unit: string | null = '%',
  period: string | null = null,
): Metric => ({ id: randomUUID(), type: 'change', direction, subject, by, unit, period });
const range = (
  subject: string,
  from: number,
  to: number,
  unit: string | null,
  period: string | null = null,
): Metric => ({ id: randomUUID(), type: 'from_to', subject, from, to, unit, period });
const count = (
  lead: string,
  value: number,
  what: string,
  rest: { unit?: string; atLeast?: boolean; period?: string } = {},
): Metric => ({
  id: randomUUID(),
  type: 'count',
  lead,
  value,
  what,
  unit: null,
  atLeast: false,
  period: null,
  ...rest,
});
const did = (
  text: string,
  metrics: Metric[] = [],
  used: string[] = [],
  containerId: string | null = job,
  parts: Partial<Accomplishment> = {},
) =>
  fact(containerId, {
    kind: 'accomplishment',
    schemaVersion: 1,
    text,
    use: 'free',
    action: null,
    object: null,
    method: null,
    context: null,
    skills: used,
    period: null,
    metrics,
    ...parts,
  });
const quoted = (text: string) => did(text, [], [], job, { use: 'quote_only' });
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
const project = (
  containerId: string,
  name: string,
  start: string | null = '2020-01',
  end: string | null = '2021-06',
  url: string | null = null,
) =>
  fact(containerId, {
    kind: 'project',
    schemaVersion: 1,
    name,
    period: { start, end },
    url,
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
const latency = change('decrease', 'page load latency', 30);
const signups = change('increase', 'signup conversion', 20);
const users = count('serving', 1200, 'active users');
const work = did(
  'Contributed to faster pages in TypeScript',
  [latency, signups, users],
  ['TypeScript'],
);
const facts = [here, there, studied, work];

const unit = (text: string, evidence: ApprovedFact[] = [work]): Unit => ({
  id: randomUUID(),
  revision: 1,
  kind: 'bullet',
  text,
  supportingFactRevisionIds: evidence.map(({ revisionId }) => revisionId),
});
const check = (text: string, evidence: ApprovedFact[] = [work], all: ApprovedFact[] = facts) =>
  checkUnit(unit(text, evidence), all, skills, now);
const codes = (...args: Parameters<typeof check>) => check(...args).map(({ code }) => code);
// the words that are reported as numbers
const loose = (...args: Parameters<typeof check>) =>
  check(...args)
    .filter(({ code }) => code === 'number_unsupported')
    .map(({ quote }) => quote);
// facts of their own beside the usual ones
const only = (...own: ApprovedFact[]) => [own, [...facts, ...own]] as const;

describe('evidence_invalid', () => {
  it('passes a unit with approved evidence', () => {
    expect(check('Wrote TypeScript for the pages')).toEqual([]);
  });

  it('refuses a unit without evidence, and a retired or pending fact', () => {
    expect(codes('Wrote pages', [])).toEqual(['evidence_invalid']);
    // a retired or pending fact is not among the approved ones
    const gone = did('Wrote pages');
    expect(check('Wrote pages', [work, gone])).toMatchObject([
      { code: 'evidence_invalid', severity: 'error', quote: null },
    ]);
  });

  it('refuses a certification that has expired or is not yet issued', () => {
    const held = certification('Certified Cloud Practitioner', '2024-01', '2027-01');
    const over = certification('Certified Cloud Practitioner', '2020-01', '2023-01');
    const later = certification('Certified Cloud Practitioner', '2027-03', null);
    const text = 'Certified Cloud Practitioner';
    expect(codes(text, [held], [held])).toEqual([]);
    expect(codes(text, [over], [over])).toContain('evidence_invalid');
    expect(codes(text, [later], [later])).toContain('evidence_invalid');
  });
});

// about twenty invented results, one of each shape
const RESULTS: Metric[] = [
  change('decrease', 'page load time', 30),
  change('increase', 'signup conversion', 20),
  change('decrease', 'build time', 2.5, 'min'),
  change('increase', 'throughput', 3, 'x'),
  change('decrease', 'hosting cost', 5000, 'USD'),
  change('increase', 'revenue', 1200000, '$', 'in 6 months'),
  change('decrease', 'memory use', 512, null, 'within 2 weeks'),
  change('increase', 'test coverage', 0.5, 'percent'),
  change('decrease', 'response time', 40, 'ms', 'in 2019'),
  range('build time', 40, 5, 'min'),
  range('uptime', 99, 99.9, '%'),
  range('frame rate', 30, 60, 'fps', 'over 3 months'),
  range('error count', 1500, 0, null),
  range('monthly spend', 9000, 7000, '€'),
  count('serving', 1200, 'active users'),
  count('mentoring', 100, 'developers', { atLeast: true }),
  count('securing', 50000, 'in grants', { unit: 'USD' }),
  count('reaching', 90, 'test coverage', { unit: '%' }),
  count('hosting', 40, 'meetups', { period: 'in 2 years' }),
  count('across', 3, 'regions', { unit: 'x', atLeast: true }),
  count('answering within', 40, 'at the peak', { unit: 'ms' }),
];
const AROUND: ((words: string) => string)[] = [
  (words) => words,
  (words) => `${words[0]!.toUpperCase()}${words.slice(1)} by adding a cache.`,
  (words) => `Rewrote the service, ${words} for the team`,
  (words) => `Rewrote the service and ${words}.`,
  (words) => words.toUpperCase(),
  (words) => `Rewrote it (${words}), then left`,
  (words) => `"${words}"; kept it`,
  (words) => `Rewrote it: ${words}!`,
  (words) => `Rewrote it, ${words}\u2014and kept it`,
  (words) => `Rewrote it\u2014${words}`,
  (words) => `Rewrote  the\nservice,\n${words.replaceAll(' ', '  ')}`,
];

describe('numbers: a wording of a result', () => {
  it.each(RESULTS.map((result) => [wordingsOf(result).at(-1)!, result] as const))(
    'passes every wording wherever it stands: %j',
    (_, result) => {
      const [own, all] = only(did('Rewrote the service', [result]));
      for (const words of wordingsOf(result)) {
        for (const place of AROUND) {
          const text = place(words);
          expect(check(text, own, all), JSON.stringify(text)).toEqual([]);
        }
      }
    },
  );

  it('takes two results, and a name of the record before one', () => {
    expect(check('Reduced page load latency by 30%, serving 1,200 active users')).toEqual([]);
  });

  it('takes the longer of two wordings that hold each other', () => {
    const [own, all] = only(
      did('Grew it', [
        count('serving', 1200, 'users'),
        count('serving', 1200, 'users in 2 regions'),
        change('decrease', 'latency', 30, '%', 'in 6 months'),
      ]),
    );
    expect(codes('Serving 1,200 users in 2 regions', own, all)).toEqual([]);
    expect(codes('Cut latency by 30% in 6 months', own, all)).toEqual([]);
  });

  it.each([
    // 20% written as 40%
    ['increased signup conversion by 40%', '40%'],
    ['increased signup conversion by thirty percent', 'thirty'],
    ['reduced page load latency by 130%', '130%'],
    ['reduced page load latency by 30%5', '30%5'],
    ['reduced page load latency by 30%+', '30%+'],
    ['reduced page load latency by 30%-40%', '30%-40%'],
    ['reduced page load latency by 30%\u201340%', '30%-40%'],
    ['reduced page load latency by 30 %', '30'],
    ['reduced page load latency by 3\u200b0\u0660%', '30\u0660%'],
    ['serving 1.2k active users', '1.2k'],
    ['serving 1,200,000 active users', '1,200,000'],
    ['serving $1,200 active users', '$1,200'],
    ['serving 1,200+ active users', '1,200+'],
    ['serving 1200 active users', '1200'],
    ['Cut 1,200 active users', '1,200'],
    ['Cut page load latency for 30% of users', '30%'],
    ['Raised the frame rate to 30fps', '30fps'],
    ['Held 30fps', '30fps'],
    ['Hired engineers with min. 5 years of experience.', '5'],
    ['Reduced page load latency by 30% in 2021', '2021'],
    ['Doubled signup conversion', 'Doubled'],
    ['Kept it for a decade', 'decade'],
    ['Cut incidents to zero', 'zero'],
    ['Cut it by two thirds', 'two'],
    ['Shipped in March 2018', '2018'],
    ['Ran the editor 2019-2021', '2019-2021'],
    ['Wrote \u0663 editors', '\u0663'],
    ['Wrote \uff13 editors', '3'],
    ['Wrote m\u00b2 editors', 'm2'],
  ])('refuses %j', (text, quote) => {
    expect(loose(text)).toContain(quote);
    expect(codes(text)).toContain('number_unsupported');
  });

  it('does not take a change of one thing for a change of another', () => {
    const [own, all] = only(did('Raised it', [change('increase', 'request throughput', 30)]));
    expect(loose('Cut latency by 30%', own, all)).toEqual(['30%']);
  });

  it('refuses a result that goes on where its own words end', () => {
    const [own, all] = only(
      did('Grew it', [
        change('increase', 'sales', 30, null),
        change('increase', 'reach', 5),
        count('mentoring', 100, 'developers', { atLeast: true }),
        count('coaching', 100, 'interns'),
      ]),
    );
    for (const text of [
      'increased sales by 30 %',
      'increased sales by 30 k',
      'increased sales by 30 M',
      'increased sales by 30 bn',
      'increased sales by 30 mm',
      'increased sales by 30 mil',
      'increased sales by 30 mio',
      'increased sales by 30 bil',
      'increased sales by 30 t',
      'increased sales by 30 tn',
      'increased sales by 30 trn',
      'increased sales by 30 grand',
      'increased sales by 30 trillion',
      'increased sales by 30 lakh',
      'increased sales by 30 x',
      'increased sales by 30 \u00d7',
      'increased sales by 30 times',
      'increased sales by 30 fold',
      'increased sales by 30 per cent',
      'increased sales by 30 percent',
      'increased sales by 30 pct',
      'increased sales by 30 \u2030',
      'increased sales by 30\u2030',
      'increased sales by 30\u00d7',
      'increased sales by 30\u20ac',
      'increased sales by 30 \u00a5',
      'increased sales by 30 percent',
      'increased sales by 30 million',
      'increased sales by 30 000',
      'increased sales by 30,000',
      'increased sales by 30.5',
      'increased reach by 5%.0',
      'mentoring 100 developers',
      'coaching 100+ interns',
      'recoaching 100 interns',
      '-coaching 100 interns',
    ]) {
      expect(codes(text, own, all), text).toContain('number_unsupported');
    }
  });

  it.each(['for the team', 'by moving it', 'to the tier', 'in the mill', 'in total', 'x-ray side'])(
    'takes a wording that goes on with other words: %j',
    (words) => {
      expect(codes(`Reduced page load latency by 30% ${words}`)).toEqual([]);
    },
  );

  it.each(['fourfold', 'quintupled', 'hundred+', 'two/three'])('refuses %j', (word) => {
    expect(loose(`Raised signup conversion ${word}`)).toEqual([word]);
  });

  it('takes no wording of a fact that is not cited, or not approved or in use', () => {
    const [own, all] = only(did('Sped up search', [change('decrease', 'search time', 45)]));
    const text = 'cut search time by 45%';
    expect(codes(text, own, all)).toEqual([]);
    expect(codes(text, [work], all)).toEqual(['number_unsupported']);
    // a retired or pending fact is not among the approved ones
    expect(codes(text, own, facts)).toEqual(['evidence_invalid', 'number_unsupported']);
    const [later, soon] = only(
      did('Sped up search', [change('decrease', 'search time', 45)], [], null, {
        period: { start: '2027-03', end: null },
      }),
    );
    expect(codes(text, later, soon)).toEqual(['evidence_invalid', 'number_unsupported']);
  });
});

describe('numbers: the exact line', () => {
  const line =
    'Led the move of 40 Kubernetes services at Northwind Labs, cutting costs 25% in 2019.';
  const [own, all] = only(did(line, []));

  it.each([line, line.slice(0, -1), `  ${line.replaceAll(' ', ' \n ')}  `])(
    'passes the number, name, skill and verb checks: %j',
    (text) => {
      expect(check(text, own, all)).toEqual([]);
      expect(check(text, [work, ...own], all)).toEqual([]);
    },
  );

  it.each([
    line.replace('40', '41'),
    line.replace('Led', 'Lead'),
    line.toUpperCase(),
    `${line}.`,
    line.replace(', cutting costs 25% in 2019', ''),
  ])('does not pass a line that is changed: %j', (text) => {
    expect(codes(text, own, all)).toContain('number_unsupported');
  });

  it('still checks the evidence', () => {
    const gone = did('Wrote pages');
    expect(codes(line, [...own, gone], all)).toEqual(['evidence_invalid']);
    expect(codes(line, own, facts)).toContain('number_unsupported');
    expect(codes(line, [work], all)).toContain('number_unsupported');
  });
});

describe('quote_changed', () => {
  const line = 'Head hunted to help start a new department within Example Fiber in 2021.';
  const [own, all] = only(quoted(line));

  it.each([line, line.slice(0, -1), line.replaceAll(' ', '  ')])('takes the line: %j', (text) => {
    expect(check(text, own, all)).toEqual([]);
  });

  it.each([
    ['one word changed', line.replace('help', 'helped')],
    ['shortened', 'Head hunted to help start a new department.'],
    ['merged with another line', `${line} Contributed to faster pages in TypeScript.`],
    ['other case', line.toUpperCase()],
  ])('refuses a line with %s', (_, text) => {
    expect(check(text, own, all)).toContainEqual({
      code: 'quote_changed',
      severity: 'error',
      quote: null,
      message: expect.any(String),
    });
  });

  it('refuses the line beside any other fact', () => {
    expect(codes(line, [...own, work], all)).toEqual(['quote_changed']);
    expect(codes(line, [...own, here], all)).toEqual(['quote_changed']);
    expect(codes(line, [...own, quoted('Ran the desk')], all)).toContain('quote_changed');
    expect(codes(line, [...own, ...own], all)).toEqual([]);
  });
});

describe('numbers: compounds of the evidence', () => {
  const [own, all] = only(
    did('Moved a four-person team to a 5,000-seat tenant', [], [], job, {
      method: 'with a three-stage rollout',
      context: 'for a Twenty-bed ward',
    }),
  );

  it.each([
    'Built tools for a four-person team',
    'Four-person teams: built their tools',
    'Ran the 5,000-seat tenant.',
    'Planned a three-stage rollout',
    'Wrote the (twenty-bed) rota',
  ])('takes %j', (text) => {
    expect(codes(text, own, all)).toEqual([]);
  });

  it.each([
    'Built tools for a five-person team',
    'Built tools for a 4-person team',
    'Built tools for a four person team',
    'Ran the 5000-seat tenant',
    'Ran the 15,000-seat tenant',
    'Ran the $5,000-seat tenant',
    'Ran a four-person-year effort',
  ])('refuses %j', (text) => {
    expect(codes(text, own, all)).toEqual(['number_unsupported']);
  });

  it('takes a compound only from a cited accomplishment', () => {
    expect(codes('Built tools for a four-person team', [work], all)).toEqual([
      'number_unsupported',
    ]);
    const held = certification('Certified four-person crew lead', '2024-01', null);
    expect(codes('Ran a four-person shift', [held], [...all, held])).toEqual([
      'number_unsupported',
    ]);
  });

  it.each([
    ['Grew the team by twenty-five', 'Hired twenty-five engineers'],
    ['Cut it by two-thirds', 'Cut latency by two-thirds'],
    ['Grew it by 30-percent', 'Cut costs by 30-percent'],
    ['Grew it 10-fold', 'Grew revenue 10-fold'],
    ['Grew it 30-40', 'Hired 30-40 engineers'],
  ])('does not take an amount of %j for a compound', (written, claim) => {
    const [cited, held] = only(did(written));
    expect(codes(claim, cited, held)).toContain('number_unsupported');
  });
});

describe('numbers: names of the evidence', () => {
  const [own, all] = only(
    did('Moved files to S3 and Office 365 with Python 3', [], ['Office 365', 'Python 3', 'S3']),
  );

  it.each(['Moved S3, Office 365 and Python 3 work', 'Moved office 365 files (S3).'])(
    'takes digits in a name of the evidence: %j',
    (text) => {
      expect(codes(text, own, all).filter((code) => code === 'number_unsupported')).toEqual([]);
    },
  );

  it.each([
    ['Moved EC2 work', 'EC2'],
    ['Moved 365 users to Office', '365'],
    ['Moved S3.5 work', 'S3.5'],
    ['Moved $365 to Office 365,000', '$365'],
    ['Moved \u00a5S3 files', '\u00a5S3'],
  ])('refuses %j', (text, quote) => {
    expect(loose(text, own, all)).toContain(quote);
  });

  it('takes digits in the name of an employer of the evidence, and of no other', () => {
    const at = employment(job, 'Studio 54', 'Analyst', '2018', 'present');
    const made = did('Built reports');
    const all54 = [at, made, there];
    expect(codes('Built reports at Studio 54', [made], all54)).toEqual([]);
    const elsewhere = employment(otherJob, '7 Layers', 'Analyst', '2012', '2015');
    expect(codes('Built reports at 7 Layers', [made], [...all54, elsewhere])).toEqual([
      'number_unsupported',
      'name_mismatch',
    ]);
  });

  it('counts a skill and a name of a part of the fact as shown', () => {
    const [cited, held] = only(
      did('Sped up the pages', [change('decrease', 'Kubernetes spend', 30)], [], job, {
        method: 'by adding a Spring Boot cache',
      }),
    );
    expect(codes('Cut Kubernetes spend by 30% with Spring Boot', cited, held)).toEqual([]);
  });
});

describe('numbers: a length of experience', () => {
  // the job runs from March 2018 to December 2026: 106 months
  const [own, all] = only(
    did('Built editors in TypeScript and JavaScript', [], ['TypeScript', 'JavaScript']),
  );
  const at = (text: string) => codes(text, [work, ...own], all);

  it.each([
    '8 years of experience',
    '8 years of experience.',
    '8+ years of experience',
    '106 months of experience',
    '1 year of experience',
    'With 8 years of experience. Builds editors.',
    'Over 8 years of experience with TypeScript',
    '8 years of experience in TypeScript. Builds editors',
    'Software Engineer with 8 years of experience.',
    'software engineer with 8+ years of experience in javascript',
    '8 years  of experience with\nTS',
  ])('takes what the dates show: %j', (text) => {
    expect(at(text)).toEqual([]);
  });

  it.each([
    '9 years of experience',
    '107 months of experience',
    '8 years of experience building editors',
    '8 years of TypeScript experience',
    '8 years of experience with TypeScript and JavaScript',
    '8 years of experience with TypeScript, JavaScript',
    '8 years of experience in payments',
    '8 years of experience-led design',
    '8 years of experience, with TypeScript',
    'Mentored engineers with 8 years of experience',
    'Builds editors with 8 years of experience',
    'Builds editors. 8 years of experience.',
    'Engineering Manager with 8 years of experience',
    'With over 8 years of experience',
    'Eight years of experience',
    '8 years experience',
    '8.5 years of experience',
    '8-year experience',
  ])('refuses %j', (text) => {
    expect(at(text)).toContain('number_unsupported');
  });

  it('takes "over" only for more than the number', () => {
    const other = randomUUID();
    const whole = employment(other, 'Initech', 'Analyst', '2019-01', '2026-12');
    const made = did('Built reports', [], [], other);
    const held = [whole, made];
    expect(codes('8 years of experience', [made], held)).toEqual([]);
    expect(codes('8+ years of experience', [made], held)).toEqual([]);
    expect(codes('Over 8 years of experience', [made], held)).toEqual(['number_unsupported']);
    expect(codes('Over 95 months of experience', [made], held)).toEqual([]);
  });

  it('is refused one month short', () => {
    const other = randomUUID();
    const short = employment(other, 'Initech', 'Analyst', '2019-01', '2026-11');
    const made = did('Built reports', [], [], other);
    const at95 = (text: string) => codes(text, [made], [short, made]);
    expect(at95('95 months of experience')).toEqual([]);
    expect(at95('8 years of experience')).toEqual(['number_unsupported']);
  });

  it('counts for a skill only the facts that name it', () => {
    const recent = did('Ran the Kubernetes clusters', [], ['K8s'], job, {
      period: { start: '2026-01', end: 'present' },
    });
    const held = [...facts, recent];
    const claim = (text: string) => codes(text, [work, recent], held);
    expect(claim('8 years of experience with Kubernetes')).toEqual(['number_unsupported']);
    expect(claim('8 years of experience')).toEqual([]);
    expect(claim('12 months of experience with Kubernetes')).toEqual([]);
    expect(claim('13 months of experience with Kubernetes')).toEqual(['number_unsupported']);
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
    expect(codes(text, [work, there, studied])).toEqual([]);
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
    expect(codes(text, [own], all)).toEqual([]);
    expect(codes(text, [bare], all)).toContain('name_mismatch');
    // "at" and "for" name the employer, whatever the skills are
    expect(codes(`Ran services at ${used}`, [own], all)).toContain('name_mismatch');
    expect(codes(`Ran services for ${employer}`, [own], all)).toContain('name_mismatch');
  });

  it('takes a longer name of the evidence that holds another one', () => {
    const senior = employment(job, 'Example Works', 'Senior Software Engineer', '2018', 'present');
    const junior = employment(otherJob, 'Northwind Labs', 'Software Engineer', '2012', '2015');
    const all = [senior, junior, work];
    expect(codes('Hired as Senior Software Engineer', [work], all)).toEqual([]);
  });
});

describe('a project of the record', () => {
  const [side, other] = [randomUUID(), randomUUID()];
  const tracker = project(side, 'Meal Tracker 2');
  const weather = project(other, 'Weather Station');
  const made = did('Built the pages', [], [], side);
  const all = [...facts, tracker, weather, made];

  it('takes the name of the project that the evidence belongs to, digits included', () => {
    expect(codes('Built the pages of Meal Tracker 2', [made], all)).toEqual([]);
    expect(codes('Meal Tracker 2', [tracker], all)).toEqual([]);
  });

  it('refuses the name of another project', () => {
    expect(codes('Built the pages of Weather Station', [made], all)).toEqual(['name_mismatch']);
    expect(codes('Built the pages of Meal Tracker 2', [work], all)).toEqual([
      'number_unsupported',
      'name_mismatch',
    ]);
  });

  it('counts the name as words of the fact', () => {
    const dashboard = project(side, 'React');
    expect(codes('Built React', [dashboard], [dashboard])).toEqual([]);
    expect(codes('Built React', [work], [...facts, dashboard])).toContain('skill_unsupported');
  });

  it('does not count its time as experience', () => {
    expect(codes('6 months of experience', [made], all)).toEqual(['number_unsupported']);
  });

  it('refuses a project that has not started', () => {
    const later = project(side, 'Meal Tracker 2', '2027-03', null);
    expect(codes('Meal Tracker 2', [later], [later])).toContain('evidence_invalid');
  });

  it('heads an entry with its name and dates, and no organisation', () => {
    const entry: ResumeEntry = {
      id: randomUUID(),
      containerId: side,
      title: 'Meal Tracker 2',
      org: null,
      dates: { start: '2020-01', end: '2021-06' },
      units: [],
    };
    expect(checkEntry(entry, all)).toEqual([]);
    for (const wrong of [
      { title: 'Meal Tracker' },
      { org: 'Example Works Inc.' },
      { dates: null },
    ]) {
      expect(checkEntry({ ...entry, ...wrong }, all), JSON.stringify(wrong)).toMatchObject([
        { code: 'name_mismatch' },
      ]);
    }
  });
});

describe('skill_unsupported', () => {
  const made = (text: string, used: string[] = []) => {
    const own = did(text, [], used);
    return (claim: string) => codes(claim, [own], [...facts, own]);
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
    expect(codes('Tuned PostgreSQL', [work], [...facts, other])).toEqual(['skill_unsupported']);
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
    expect(codes('Built reports at Oracle', [own], all)).toEqual([]);
    expect(codes('Tuned Oracle reports', [own], all)).toEqual(['skill_unsupported']);
  });

  it('works without a dictionary and without facts', () => {
    expect(checkUnit(unit('Wrote code', []), [], [], now)).toMatchObject([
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
    expect(codes('Leading the migration', [own], [...facts, own])).toEqual([]);
    const managed = did('Ran the team', [], [], otherJob);
    expect(codes('Managed and led the team', [managed], [...facts, managed])).toEqual([]);
  });
});

describe('edge cases', () => {
  it.each(['', '   \n '])('finds nothing in %j', (text) => {
    expect(codes(text)).toEqual([]);
  });

  it('refuses a text that is only a number', () => {
    expect(loose('30%')).toEqual(['30%']);
    expect(loose('2021.')).toEqual(['2021']);
  });

  it('says each thing once', () => {
    expect(check('Cut it by 40% and by 40%', [work, work])).toHaveLength(1);
  });

  it('takes a wording that a line break splits', () => {
    expect(codes('Reduced page load latency by\n30%')).toEqual([]);
  });

  it.each(['1', '1,', '1.', '.', ',', '$', '%', '-', '+', '(', ' 1', '30% ', '8 years of '])(
    'takes no time over 1000 and over 200,000 characters of %j',
    (part) => {
      for (const size of [1000, 200_000]) {
        const text = part.repeat(Math.ceil(size / part.length)).slice(0, size);
        const started = performance.now();
        check(text);
        expect(performance.now() - started, String(size)).toBeLessThan(5000);
      }
    },
  );

  it.each([
    'reduced page load latency by 30% ',
    'serving 1,200 active users and ',
    'Example Works ',
    'Go ',
    'led to ',
  ])('takes no time over a long run of %j', (part) => {
    const text = part.repeat(Math.ceil(200_000 / part.length));
    const started = performance.now();
    check(text);
    expect(performance.now() - started).toBeLessThan(5000);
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

  it.each(['https://example.org/other', null, undefined])(
    'refuses a link that is not that of the fact: %s',
    (url) => {
      const tool = randomUUID();
      const routes = 'https://example.org/routes';
      const facts = [project(tool, 'Route Planner', '2020-01', '2021-06', routes)];
      const part = {
        containerId: tool,
        title: 'Route Planner',
        org: null,
        dates: { start: '2020-01', end: '2021-06' },
      };

      expect(checkEntry(entry({ ...part, url: routes }), facts)).toEqual([]);
      expect(checkEntry(entry({ ...part, url }), facts)).toMatchObject([
        { code: 'name_mismatch', message: 'The link is not that of the approved fact.' },
      ]);
    },
  );

  it('takes no link for a job or a school', () => {
    const linked = entry({ url: 'https://example.org/works' });

    expect(checkEntry(linked, facts)).toMatchObject([
      { code: 'name_mismatch', quote: 'https://example.org/works' },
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
