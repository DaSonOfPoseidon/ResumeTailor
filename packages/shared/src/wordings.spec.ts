import type { Metric } from './facts.js';
import { amountText, numbersIn, uncoveredNumbers, wordingsOf } from './wordings.js';

const id = '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01';

describe('amountText', () => {
  it.each<[number, string | null, string]>([
    [0, null, '0'],
    [40, null, '40'],
    [1200, null, '1,200'],
    [1234567.891, null, '1,234,567.891'],
    [2.5, null, '2.5'],
    [30, '%', '30%'],
    [30, 'Percent', '30%'],
    [5000, 'USD', '$5,000'],
    [5000, 'usd', '$5,000'],
    [5000, '$', '$5,000'],
    [5000, 'EUR', '€5,000'],
    [5000, '€', '€5,000'],
    [5000, 'GBP', '£5,000'],
    [5000, '£', '£5,000'],
    [3, 'x', '3x'],
    [3, 'Times', '3x'],
    [40, 'min', '40 min'],
    [1, 'users', '1 users'],
    // never in exponent form, and never rounded
    [1e21, null, '1,000,000,000,000,000,000,000'],
    [1.5e22, 'USD', '$15,000,000,000,000,000,000,000'],
    [1e-7, null, '0.0000001'],
    [1.5e-7, '%', '0.00000015%'],
    [0.1234567891234, null, '0.1234567891234'],
    [-0, null, '0'],
  ])('writes %s with the unit %s as %s', (value, unit, text) => {
    expect(amountText(value, unit)).toBe(text);
  });
});

describe('wordingsOf', () => {
  const change: Metric = {
    type: 'change',
    id,
    direction: 'decrease',
    subject: 'page load time',
    by: 30,
    unit: '%',
    period: null,
  };
  const fromTo: Metric = {
    type: 'from_to',
    id,
    subject: 'build time',
    from: 40,
    to: 5,
    unit: 'min',
    period: null,
  };

  it('words a decrease', () => {
    expect(wordingsOf(change)).toEqual([
      'reduced page load time by 30%',
      'cut page load time by 30%',
      'lowered page load time by 30%',
      'reducing page load time by 30%',
      'cutting page load time by 30%',
      'lowering page load time by 30%',
    ]);
  });

  it('words an increase', () => {
    expect(wordingsOf({ ...change, direction: 'increase', subject: 'sales', unit: null })).toEqual([
      'increased sales by 30',
      'raised sales by 30',
      'grew sales by 30',
      'increasing sales by 30',
      'raising sales by 30',
      'growing sales by 30',
    ]);
  });

  it('words a range that went down, and one that went up', () => {
    expect(wordingsOf(fromTo)).toEqual([
      'reduced build time from 40 min to 5 min',
      'cut build time from 40 min to 5 min',
      'lowered build time from 40 min to 5 min',
      'reducing build time from 40 min to 5 min',
      'cutting build time from 40 min to 5 min',
      'lowering build time from 40 min to 5 min',
      'build time from 40 min to 5 min',
    ]);
    expect(wordingsOf({ ...fromTo, subject: 'uptime', from: 0, to: 99.9, unit: '%' })).toEqual([
      'increased uptime from 0% to 99.9%',
      'raised uptime from 0% to 99.9%',
      'grew uptime from 0% to 99.9%',
      'increasing uptime from 0% to 99.9%',
      'raising uptime from 0% to 99.9%',
      'growing uptime from 0% to 99.9%',
      'uptime from 0% to 99.9%',
    ]);
  });

  it('words a count with its own lead-in, as it was typed', () => {
    const count = {
      type: 'count',
      id,
      lead: 'serving',
      value: 1200,
      atLeast: false,
      unit: null,
      what: 'active users',
      period: null,
    } as const;
    expect(wordingsOf(count)).toEqual(['serving 1,200 active users']);
    expect(wordingsOf({ ...count, value: 1 })).toEqual(['serving 1 active users']);
  });

  it.each([
    ['secured', 50_000, '$', 'in grants', 'secured $50,000 in grants'],
    ['reached', 90, '%', 'test coverage', 'reached 90% test coverage'],
    ['answering within', 40, 'ms', 'at the peak', 'answering within 40 ms at the peak'],
  ])('keeps the unit of a count: %s %s %s', (lead, value, unit, what, wording) => {
    const count = { type: 'count', id, lead, value, unit, what, period: null } as const;
    expect(wordingsOf({ ...count, atLeast: false })).toEqual([wording]);
  });

  it.each([
    [100, null, 'daily emails', 'answering 100+ daily emails'],
    [1000, 'USD', 'in grants', 'answering $1,000+ in grants'],
    [90, '%', 'of calls', 'answering 90%+ of calls'],
    [3, 'x', 'the volume', 'answering 3x+ the volume'],
    [40, 'min', 'of calls', 'answering 40+ min of calls'],
  ])('writes "or more" after the number of a count: %s %s', (value, unit, what, wording) => {
    const lead = 'answering';
    const count = { type: 'count', id, lead, value, unit, what, period: null } as const;
    expect(wordingsOf({ ...count, atLeast: true })).toEqual([wording]);
  });

  it('adds a second form of each wording that ends with the time span', () => {
    const count: Metric = {
      type: 'count',
      id,
      lead: 'migrated',
      value: 40,
      atLeast: false,
      unit: null,
      what: 'services',
      period: 'in 6 months',
    };
    expect(wordingsOf(count)).toEqual(['migrated 40 services', 'migrated 40 services in 6 months']);
    const all = wordingsOf({ ...change, period: 'within a year' });
    expect(all).toHaveLength(12);
    expect(all.slice(6)).toEqual(wordingsOf(change).map((wording) => `${wording} within a year`));
    expect(new Set(all).size).toBe(12);
  });
});

describe('numbersIn', () => {
  it('finds the words with a digit, without the punctuation around them', () => {
    expect(numbersIn('Saved $5M (40%) for 1.2k users of S3, 2019–2021. Added +30%!')).toEqual([
      '$5M',
      '40%',
      '1.2k',
      'S3',
      '2019',
      '2021',
      '+30%',
    ]);
  });

  it('finds number words, but not "one"', () => {
    expect(
      numbersIn(
        'One of two teams: Twelve, thirteen, twenty-five, a dozen, hundreds, Thousands, one million, billion, half, twice, doubled, tripled, halved, percent.',
      ),
    ).toEqual([
      'two',
      'Twelve',
      'thirteen',
      'twenty-five',
      'dozen',
      'hundreds',
      'Thousands',
      'million',
      'billion',
      'half',
      'twice',
      'doubled',
      'tripled',
      'halved',
      'percent',
    ]);
    expect(numbersIn('Someone often wrote a network of tensors')).toEqual([]);
  });

  it.each([
    'zero',
    'halve',
    'halves',
    'halving',
    'double',
    'doubles',
    'doubling',
    'triple',
    'triples',
    'tripling',
    'quadruple',
    'quadruples',
    'quadrupled',
    'quadrupling',
    'twofold',
    'threefold',
    'tenfold',
    'hundredfold',
    'thirds',
    'quarters',
    'fifths',
    'tenths',
    'decade',
    'Decades',
    // every multiple, not only the small ones
    'fourfold',
    'Fivefold',
    'sevenfold',
    'fiftyfold',
    'thousandfold',
    'millionfold',
    'thrice',
    'quintupled',
    'sextuple',
    'septupling',
    'octupled',
    'nonuples',
    'decupled',
    'centupled',
    'trillion',
    'trillions',
    'lakh',
    'crores',
    'hundredth',
    'thousandth',
    'millionth',
    'billionth',
    // a mark beside the word, or two words joined by one
    'hundred+',
    'two/three',
    'ten&twelve',
    '~fifty',
    'million_plus',
    '$million',
    'two.five',
    "ten's",
  ])('finds %s', (word) => {
    expect(numbersIn(`Then ${word}, again`)).toEqual([word]);
  });

  it.each(['manifold', 'scaffold', 'unfold', 'multiple', 'doubly', 'triplet', 'tensor'])(
    'leaves %s, which states no amount',
    (word) => {
      expect(numbersIn(`Then ${word}, again`)).toEqual([]);
    },
  );

  it('leaves "once", and the singular of a fraction that is also an ordinary word', () => {
    expect(numbersIn('Once ran a third-party tool in the last quarter at headquarters')).toEqual(
      [],
    );
  });

  it('takes no time over a long run of punctuation', () => {
    const started = Date.now();
    expect(numbersIn(`1${'.'.repeat(200_000)}x ${'('.repeat(200_000)}`)).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('uncoveredNumbers', () => {
  const uncovered = (text: string, metrics: Metric[] = [], skills: string[] = []) =>
    uncoveredNumbers({ text, metrics, skills });
  const count = (value: number, period: string | null = null): Metric => ({
    type: 'count',
    id,
    lead: 'serving',
    value,
    atLeast: false,
    unit: null,
    what: 'users',
    period,
  });
  const change = (by: number, unit: string | null): Metric => ({
    type: 'change',
    id,
    direction: 'decrease',
    subject: 'cost',
    by,
    unit,
    period: null,
  });

  it('names every number that no result, time span or skill holds, once', () => {
    expect(uncovered('Cut cost by 30% for 1,200 users in 2021, then 30% more')).toEqual([
      '30%',
      '1,200',
      '2021',
    ]);
    expect(uncovered('Wrote a tool')).toEqual([]);
  });

  it('knows the number of each kind of result', () => {
    const fromTo: Metric = {
      type: 'from_to',
      id,
      subject: 'build time',
      from: 40,
      to: 5,
      unit: 'min',
      period: null,
    };
    expect(uncovered('From 40 to 5 min', [fromTo])).toEqual([]);
    expect(uncovered('Cut cost by 30% across 3 sites', [change(30, '%'), count(3)])).toEqual([]);
    expect(
      uncovered('Saved $5,000 and ran 3x faster', [change(5000, 'USD'), change(3, 'x')]),
    ).toEqual([]);
  });

  it('takes "1200" for "1,200", and "30 percent" for 30 with "%"', () => {
    expect(uncovered('Served 1200 users', [count(1200)])).toEqual([]);
    expect(uncovered('Served 1,200 users', [count(1200)])).toEqual([]);
    expect(uncovered('Cut cost 30 percent', [change(30, '%')])).toEqual([]);
  });

  it('counts anything doubtful as not held', () => {
    expect(uncovered('Cut cost 30', [change(30, '%')])).toEqual(['30']);
    expect(uncovered('Cut cost 30%', [count(30)])).toEqual(['30%']);
    expect(uncovered('Served 1.2k users', [count(1200)])).toEqual(['1.2k']);
    expect(uncovered('Served 12,00 users', [count(1200)])).toEqual(['12,00']);
    expect(uncovered('Doubled sales', [change(2, 'x')])).toEqual(['Doubled']);
  });

  it('takes "100+" and "100" for two numbers', () => {
    const plus = (value: number, unit: string | null = null): Metric =>
      ({ ...count(value), atLeast: true, unit }) as Metric;
    expect(uncovered('Served 100+ users', [plus(100)])).toEqual([]);
    expect(uncovered('Served 100+ users', [count(100)])).toEqual(['100+']);
    expect(uncovered('Served 100 users', [plus(100)])).toEqual(['100']);
    // the plus may stand on either side of the unit
    expect(uncovered('Held 90+% of calls', [plus(90, '%')])).toEqual([]);
    expect(uncovered('Logged 40 hours+', [plus(40, 'hours')])).toEqual([]);
    expect(uncovered('Ran 5 C++ services', [count(5)])).toEqual([]);
    expect(uncovered('Held 90%+ of calls', [plus(90, '%')])).toEqual([]);
    expect(uncovered('Held 90+ percent of calls', [plus(90, '%')])).toEqual([]);
    expect(uncovered('Grew 3x+ and saved $1,000+', [plus(3, 'x'), plus(1000, '$')])).toEqual([]);
    expect(uncovered('Held 90%+ of calls', [plus(90)])).toEqual(['90%+']);
  });

  it('knows the unit of a count', () => {
    const grants: Metric = { ...count(50_000), unit: 'USD' } as Metric;
    expect(uncovered('Secured $50,000 in grants', [grants])).toEqual([]);
    expect(uncovered('Secured 50,000 in grants', [grants])).toEqual(['50,000']);
  });

  // a wording states them too, so they can be used
  it("knows the numbers in a result's own words", () => {
    const latency: Metric = { ...change(30, '%'), subject: 'p95 latency' } as Metric;
    expect(uncovered('Cut p95 latency by 30%', [latency])).toEqual([]);
    const sites: Metric = {
      ...count(5),
      lead: 'opened 24/7',
      what: 'sites in 2 regions',
    } as Metric;
    expect(uncovered('Opened 5 sites in 2 regions, open 24/7', [sites])).toEqual([]);
  });

  it('leaves out a compound, which can be used as it stands', () => {
    expect(uncovered('Moved a four-person team to a 5,000-seat, zero-downtime tenant')).toEqual([]);
    expect(uncovered('Grew it 10-fold, or two-thirds, or 30-percent, or twenty-five')).toEqual([
      '10-fold',
      'two-thirds',
      '30-percent',
      'twenty-five',
    ]);
  });

  it.each([
    '500-plus',
    '500-minus',
    '3-times',
    'three-time',
    '10-x',
    '30-plus-person',
    '500-odd',
    '30-ish',
    '2019-present',
    '2019-now',
    '2019-today',
    '2019-current',
    '2019-ongoing',
    '2019-onwards',
    '2019-era',
    '2019-date',
    '5-k',
    '5-m',
    '5-bn',
    '5-mm',
    '5-grand',
    '30-pct',
    '5-mil',
    '5-mio',
    '5-bil',
    '5-t',
    '5-tn',
    '5-tr',
    '5-trn',
    '30-percentage-point',
    '10-fold',
    'two-thirds',
    'four-to-one',
  ])('names %s, which states an amount or a time', (word) => {
    expect(uncovered(`Ran it ${word} then`)).toEqual([word]);
  });

  it.each(['four-person', '5,000-seat', 'three-stage', '30-minute', 'Twenty-bed', '7-figure'])(
    'leaves out %s, which says what something is like',
    (word) => {
      expect(uncovered(`Ran a ${word} thing`)).toEqual([]);
    },
  );

  it('knows the numbers of a time span and of a skill', () => {
    expect(uncovered('Served 5 users in 6 months', [count(5, 'in 6 months')])).toEqual([]);
    expect(uncovered('Moved files to S3 and office 365', [], ['s3', 'Office 365'])).toEqual([]);
  });
});
