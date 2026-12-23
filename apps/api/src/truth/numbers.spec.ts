import type { Metric } from '@resumetailor/shared';
import { type Amount, findAmounts, matchesMetric } from './numbers.js';

const show = ({ value, unit, direction, date }: Amount) =>
  [date ? 'date' : String(value), unit ?? '', direction ?? ''].filter(Boolean).join(' ');
const found = (text: string, names: string[] = [], texts: string[] = []) =>
  findAmounts(text, names, texts).map(show);

describe('findAmounts', () => {
  it.each<[string, string[]]>([
    ['', []],
    ['   ', []],
    ['Served 1,200 users', ['1200']],
    ['Served 1.2k users', ['1200']],
    ['Served 1.1k users', ['1100']],
    ['Saved $1.2M a year', ['1200000 usd']],
    ['Saved $1.2k', ['1200 usd']],
    ['Saved USD 500', ['500 usd']],
    ['Saved 500 dollars', ['500 usd']],
    ['Raised £3 million', ['3000000 gbp']],
    ['Handled 5 thousand requests', ['5000']],
    ['Reached 2 billion rows', ['2000000000']],
    ['Reached 5M users', ['5000000']],
    ['Faster by 30%', ['30 percent']],
    ['Faster by 30 percent', ['30 percent']],
    ['Faster by 30 per cent', ['30 percent']],
    ['Up 5 percentage points', ['5 points']],
    ['Kept 99.9% uptime', ['99.9 percent']],
    ['Changed it -5%', ['5 percent']],
    ['10x faster', ['10 times']],
    ['10× faster', ['10 times']],
    ['x10 faster', ['10 times']],
    ['5 times faster', ['5 times']],
    ['a 3-fold gain', ['3 times']],
    ['a tenfold gain', ['10 times']],
    ['a two-fold gain', ['2 times']],
    ['Doubled throughput', ['2 times increase']],
    ['Tripled throughput', ['3 times increase']],
    ['Quadrupled throughput', ['4 times increase']],
    ['Halved the build time', ['50 percent decrease']],
    ['Cut the bill in half', ['50 percent decrease']],
    ['Ran it twice as fast', ['2 times']],
    ['thirty percent less', ['30 percent']],
    ['Led twenty-five people', ['25']],
    ['one hundred and twenty tests', ['120']],
    ['a dozen services', ['12']],
    ['a hundred services', ['100']],
    ['thousands of users', ['1000']],
    ['tens of thousands of users', ['10000']],
    ['double-digit growth', ['NaN']],
    ['Helped double revenue', ['2 times increase']],
    ['Set out to triple signups', ['3 times increase']],
    ['Plans that quadruple output', ['4 times increase']],
    ['Helped halve costs', ['50 percent decrease']],
    ['Output grew thrice over', ['3 times']],
    ['Grew by an order of magnitude', ['10 times']],
    ['Automated half of the checks', ['50 percent']],
    ['Automated one third of the checks', ['NaN']],
    ['Cut it by one-third', ['NaN']],
    ['Cut it by two thirds', ['NaN']],
    ['Two-thirds of the checks', ['NaN']],
    ['Cut it to a quarter', ['NaN']],
    ['Cut it by a third', ['NaN']],
    ['A third of the checks', ['NaN']],
    ['Cut it to zero', ['0']],
    ['Doubled downloads', ['2 times increase']],
    ['Tripled sign-ups', ['3 times increase']],
    ['Doubled bookings and clicks', ['2 times increase']],
    ['Doubled checkout speed', ['2 times increase']],
    ['Helped double digital sales', ['2 times increase']],
    ['Cut it by nearly half', ['50 percent']],
    ['Kept double digit growth', ['NaN']],
    ['Raised $5 M', ['5000000 usd']],
    ['Cut errors by .5%', ['0.5 percent']],
    ['Saved $.5M', ['500000 usd']],
    ['Cut latency to .2 ms', ['0.2 ms']],
    ['Cut errors (.5%)', ['0.5 percent']],
    ['Shipped v.5 of it', ['5']],
    ['Grew it in 2020. 5 services followed', ['date', '5']],
    ['Served 2 B requests', ['2000000000']],
    ['Managed $3 bn', ['3000000000 usd']],
    ['Served 5 M active users', ['5000000']],
    ['Closed 5 M&A deals', ['5']],
    ['Tuned 3 B-tree indexes', ['3']],
    ['Cut it by more than half', ['50 percent']],
    ['Cut it by more than a third', ['NaN']],
    ['Cut it by roughly a quarter', ['NaN']],
    ['Cut it by as much as a third', ['NaN']],
    ['Cut it by nearly a week', ['1 week']],
    ['Answered in about a day', ['1 day']],
    ['p99:40% of requests', ['40 percent']],
    ['Kept errors at zero', ['0']],
    ['Answered within one second', ['1 s']],
    ['Cut it to one hour', ['1 h']],
    ['Grew one percent', ['1 percent']],
    ['Answered in under a minute', ['1 min']],
    ['Answered in half a second', ['0.5 s']],
    ['Restored it within an hour', ['1 h']],
    ['Restored it in a single day', ['1 day']],
    ['over 30% faster', ['30 percent']],
    ['nearly 30% faster', ['30 percent']],
    ['200+ tests', ['200']],
    ['5-10% faster', ['5 percent', '10 percent']],
    ['P95 of 200ms', ['200 ms']],
    ['EC2 up in 200ms', ['2', '200 ms']],
    ['from 3 weeks to 2 days', ['3 week', '2 day']],
    ['Moved 10GB an hour', ['10 gb']],
    ['the same 5 and 5 again', ['5', '5']],
    ['Split\n30\n%', ['30 percent']],
    ['Release 3.2.1 shipped', ['NaN']],
    ['Kept 24/7 cover', ['NaN']],
    ['Wrote Python 3 services', ['3']],
  ])('reads %j', (text, expected) => {
    expect(found(text)).toEqual(expected);
  });

  it.each([
    'one of the first to use it',
    'the 2nd and third releases, 1st place',
    'Built 3rd-party integrations',
    'Added two-factor sign-in to a three-tier B2B app with 3D views',
    'Improved the onboarding flow',
    'Added a double-check and a double opt-in to one-click checkout',
    'Served requests all day, a day at a time',
    'Built a third-party tool for a quarter-end close and added a third party',
    'Moved to zero-downtime deploys and adopted zero trust',
    'Grew it from zero',
    'Refactored the constructor and its constructors',
    'Overrode valueOf and __proto__ with a toString',
    'Made it constructorfold',
    'Doubled down on a tool that doubles as a dashboard',
    'We double checked it, triple checked it and fixed double counting and double booking',
    'Shipped it in the second half of the year',
  ])('takes nothing from %j', (text) => {
    expect(found(text)).toEqual([]);
  });

  it('leaves out digits inside a name that the evidence has', () => {
    const names = ['S3', 'Office 365', '7-Eleven', 'ISO 27001'];
    const texts = ['Wrote Python 3 services with 24/7 cover for EC2'];
    const text = 'Moved S3, Office 365, Python 3, 7-Eleven, EC2 and ISO 27001 work to 24/7 cover';
    expect(found(text, names, texts)).toEqual([]);
    expect(found('Python 3 and Windows 11', [], ['Ran Python 3 on Windows 11'])).toEqual([]);
    expect(found('Moved S3, EC2 and Office 365 work', ['Used s3'])).toEqual(['2', '365']);
  });

  it.each<[string, string, string[]]>([
    ['Managed 5 engineers', 'Managed 5 engineers', ['5']],
    ['Also Managed 5 engineers', 'They also Managed 5 engineers', ['5']],
    ['Had Over 5 engineers', 'Had Over 5 engineers', ['5']],
    ['Ran Team 5-Person pods', 'Ran the 5-Person pods', ['5']],
    ['Cut 1/3 of it', 'Cut 1/3 of it', ['NaN']],
  ])('does not take a count in a sentence for a name: %j', (text, evidence, expected) => {
    expect(found(text, [], [evidence])).toEqual(expected);
  });

  it('reads every number of a chunk that starts with a name', () => {
    expect(found('Moved S3:40% of files', ['S3'])).toEqual(['40 percent']);
    expect(found('Moved (S3/EC2/Lambda), saving 40%', ['S3', 'EC2'])).toEqual(['40 percent']);
  });

  it('takes digits for a name only where the whole name stands', () => {
    expect(found('365 users moved to Office.', ['Office 365'])).toEqual(['365']);
    expect(found('Moved 365 users to Office 365', ['Office 365'])).toEqual(['365']);
    expect(found('Joined 365 Retail Markets', ['365 Retail Markets'])).toEqual([]);
    expect(found('Ran Server 16', ['Windows Server 16'])).toEqual(['16']);
  });

  it('takes number words in a name of the record as that name', () => {
    expect(found('Joined Two Sigma as an analyst', ['Two Sigma'])).toEqual([]);
    expect(found('Joined Seven-Eleven', ['Seven-Eleven'])).toEqual([]);
    expect(found('Grew to twelve engineers', ['Twelve'])).toEqual(['12']);
    expect(found('Hired two analysts', ['Two Sigma'])).toEqual(['2']);
  });

  it('does not take a count for a name', () => {
    expect(found('Trained 3 people', ['Python 3'])).toEqual(['3']);
    expect(found('Ran a 3-month pilot', ['Ran a 3-month pilot'])).toEqual(['3 month']);
    expect(found('Grew revenue 30%', ['Grew revenue 30%'])).toEqual(['30 percent']);
  });

  it.each([
    'Shipped it in 2021',
    'Shipped it in March 2021',
    'Shipped it on March 3, 2021',
    'Shipped it in Q3 2021',
    'Shipped it in 2021-03',
    'Shipped it in 03/2021',
    'Led the 2021 redesign',
    'Won the award (2021)',
  ])('reads a date in %j', (text) => {
    expect(found(text)).toEqual(['date']);
  });

  it('reads both years of a range', () => {
    expect(found('Ran it 2019-2021')).toEqual(['date', 'date']);
    expect(found('Ran it from 2019 to 2021')).toEqual(['date', 'date']);
    expect(found('Ran it between 2019 and 2021')).toEqual(['date', 'date']);
  });

  it('knows the months of a date', () => {
    const months = (text: string) => findAmounts(text, []).map(({ date }) => date);
    expect(months('in Q3 2021')).toEqual([{ from: 2021 * 12 + 6, to: 2021 * 12 + 8 }]);
    expect(months('in March 2021')).toEqual([{ from: 2021 * 12 + 2, to: 2021 * 12 + 2 }]);
    expect(months('in 2021')).toEqual([{ from: 2021 * 12, to: 2021 * 12 + 11 }]);
    expect(months('since 2021')).toEqual([{ from: 2021 * 12, to: 2021 * 12 + 11, ongoing: true }]);
  });

  it.each([
    'Served 2000 users',
    'Grew it to 2000',
    'Cut 2000 lines',
    'resulting in 2000 new signups',
    'Ran 2000+ jobs',
    'Saved $2000',
  ])('does not take a count for a year in %j', (text) => {
    expect(findAmounts(text, []).map(({ date }) => date)).toEqual([null]);
  });

  it('runs in linear time on hostile text', () => {
    const size = 200_000;
    const fill = (part: string) => part.repeat(Math.ceil(size / part.length)).slice(0, size);
    for (const part of [
      '1,',
      '1 ',
      '1-',
      '1.',
      '$',
      ' ',
      'two ',
      'two-',
      'and ',
      'a ',
      'in 2021 ',
      '2019-',
      'x1',
      'S3 ',
      'for 3 years ',
    ]) {
      const started = performance.now();
      findAmounts(fill(part), ['S3']);
      expect(performance.now() - started, JSON.stringify(part)).toBeLessThan(2000);
    }
    const huge = findAmounts(`Served ${'9'.repeat(size)} users`, []);
    expect(huge.map(({ value }) => value)).toEqual([Infinity]);
    expect(huge[0]!.text.length).toBeLessThanOrEqual(100);
  });
});

describe('matchesMetric', () => {
  const metric = (value: number, unit: string | null, direction = 'increase'): Metric => ({
    id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01',
    value,
    unit,
    direction: direction as Metric['direction'],
    subject: 'throughput',
    period: null,
    scope: null,
  });
  const matches = (text: string, of: Metric) => matchesMetric(findAmounts(text, [])[0]!, of);

  it.each<[string, Metric]>([
    ['30%', metric(30, '%')],
    ['30 percent', metric(30, 'percent')],
    ['1,200 users', metric(1200, 'users')],
    ['1.2k users', metric(1200, 'users')],
    ['1,200 users', metric(1.2, 'thousand users')],
    ['1.1k', metric(1100, null)],
    ['$1.2k', metric(1200, 'USD')],
    ['$1.2M', metric(1.2, 'million USD')],
    ['200ms', metric(200, 'milliseconds', 'absolute')],
    ['2x', metric(2, 'x')],
    ['doubled', metric(2, 'x')],
    ['doubled', metric(100, '%')],
    ['100%', metric(2, 'times')],
    ['halved', metric(50, '%', 'decrease')],
    ['halved', metric(2, 'x', 'decrease')],
    ['-5%', metric(5, '%', 'decrease')],
    ['-5%', metric(-5, '%', 'absolute')],
    ['thousands of users', metric(5000, 'users')],
  ])('takes %j for its metric', (text, of) => {
    expect(matches(text, of)).toBe(true);
  });

  it.each<[string, Metric]>([
    ['40%', metric(20, '%')],
    ['30%', metric(30, null)],
    ['30%', metric(30, 'USD')],
    ['30', metric(30, '%')],
    ['30 users', metric(30, '%')],
    ['$30', metric(30, 'EUR')],
    ['200ms', metric(200, 's')],
    ['200', metric(200, 'ms')],
    ['doubled', metric(100, '%', 'decrease')],
    ['halved', metric(50, '%')],
    ['+30%', metric(30, '%', 'decrease')],
    ['-30%', metric(30, '%')],
    ['-5%', metric(5, '%', 'absolute')],
    ['thousands of users', metric(1500, 'users')],
    ['9'.repeat(400), metric(1, null)],
  ])('refuses %j', (text, of) => {
    expect(matches(text, of)).toBe(false);
  });
});
