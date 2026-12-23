import { wordingsOf } from '@resumetailor/shared';
import type { StatedResult } from '../llm/tasks/import-resume.js';
import { resultOf } from './stated-result.js';

const stated = (fields: Partial<StatedResult>): StatedResult => ({
  type: 'change',
  direction: '',
  subject: '',
  from: '',
  to: '',
  amount: '',
  what: '',
  period: '',
  ...fields,
});
const change = (amount: string, fields: Partial<StatedResult> = {}) =>
  stated({ type: 'change', direction: 'decrease', subject: 'load time', amount, ...fields });
const range = (from: string, to: string, fields: Partial<StatedResult> = {}) =>
  stated({ type: 'from_to', subject: 'load time', from, to, ...fields });
const count = (amount: string, what = 'users', fields: Partial<StatedResult> = {}) =>
  stated({ type: 'count', amount, what, ...fields });

// the last wording of a result, which states all of its parts, or null when it isn't placed
const said = (result: StatedResult, line: string) => {
  const metric = resultOf(result, line);
  return metric && wordingsOf(metric).at(-1);
};
const byLine = (line: string, amount: string) => said(change(amount), line);
const counted = (line: string, amount: string, what = 'users') => said(count(amount, what), line);

describe('resultOf', () => {
  it('splits an amount as written into its number and unit', () => {
    for (const [amount, written] of [
      ['35%', '35%'],
      ['35 percent', '35%'],
      ['$250,000', '$250,000'],
      ['USD 5,000', '$5,000'],
      ['€ 40', '€40'],
      ['40€', '€40'],
      ['gbp300', '£300'],
      ['50 minutes', '50 minutes'],
      ['200ms', '200 ms'],
      ['3x', '3x'],
      ['2.5', '2.5'],
      ['2,400', '2,400'],
    ] as const) {
      expect(byLine(`Cut load time by ${amount}`, amount), amount).toBe(
        `${written} reduction in load time`,
      );
    }
  });

  it('places no amount that is more than a number and one unit', () => {
    for (const amount of [
      '',
      'half',
      '1.2k',
      '$2M',
      '$ 2 million',
      '2 bn',
      '5mm',
      'about 30',
      '30 +',
      '30 + min',
      '30++',
      '30+%+',
      '30% faster',
      '5 to 10',
      '12,00',
      '-5',
      '0',
    ]) {
      expect(byLine(`Cut load time by ${amount}`, amount), amount).toBeNull();
    }
  });

  it('gives a range the unit that one of its sides states', () => {
    const line = 'Cut load time from 40 to 5 min';
    expect(said(range('40', '5 min'), line)).toBe('load time from 40 min to 5 min');
    expect(said(range('$40', '5'), 'Cut fees from $40 to 5')).toBe('load time from $40 to $5');
    expect(said(range('40%', '5 percent'), 'Cut load from 40% to 5 percent')).toBe(
      'load time from 40% to 5%',
    );
    expect(said(range('40 min', '5 s'), 'Cut load time from 40 min to 5 s')).toBeNull();
    expect(said(range('$40', '€5'), 'Cut fees from $40 to €5')).toBeNull();
    expect(said(range('5', '5'), 'Kept load time from 5 to 5')).toBeNull();
  });

  it('takes the words after the number of a count as what was counted', () => {
    const line = 'Serves 2,400 clinics';
    expect(said(count('2,400 clinics', 'Clinics'), line)).toBe('Serves 2,400 clinics');
    expect(said(count('2,400 clinics', ''), line)).toBe('Serves 2,400 clinics');
    expect(said(count('2,400', 'clinics'), line)).toBe('Serves 2,400 clinics');
    expect(said(count('2,400 clinics', 'patients'), line)).toBeNull();
    expect(said(count('2,400 clinics', 'clinics in Ohio'), line)).toBeNull();
    expect(said(count('2,400', ''), line)).toBeNull();
  });

  it("copies a count's lead-in from the line, back to the first word that says something", () => {
    for (const [line, lead] of [
      ['Serves 40 users', 'Serves'],
      ['Managed a 40 user rollout', 'Managed a'],
      ['Resolved about 40 user issues', 'Resolved about'],
      ['Ran the desk for over 40 users', 'for over'],
      ['Supported up to 40 users', 'Supported up to'],
      ['Grew the base to at least 40', 'base to at least'],
      ['Hosted a meetup (40 users)', 'meetup'],
      ['Hosted "about 40" users', 'Hosted about'],
      ['Onboarded, roughly, 40 users', 'Onboarded roughly'],
    ] as const) {
      expect(counted(line, '40'), line).toBe(`${lead} 40 users`);
    }
  });

  it('keeps the currency of a count, which stays out of its lead-in', () => {
    expect(counted('Secured $50,000 in grants', '$50,000', 'in grants')).toBe(
      'Secured $50,000 in grants',
    );
    expect(counted('Raised USD 5,000', 'USD 5,000', 'for charity')).toBe(
      'Raised $5,000 for charity',
    );
    expect(counted('Raised 5,000€ in a week', '€5,000', 'in a week')).toBe(
      'Raised €5,000 in a week',
    );
  });

  it('places no count without words before its number, or with a mark that would be lost', () => {
    for (const line of [
      '40 users joined',
      '(40 users)',
      'About 40 users joined',
      'Answered ~40 users',
      'Answered <40 users',
      'Reached users — 40 of them',
    ]) {
      expect(counted(line, '40'), line).toBeNull();
    }
  });

  it('places a count only when the line states its number in exactly one place', () => {
    expect(counted('Trained 5 users', '5')).toBe('Trained 5 users');
    expect(counted('Trained 5 users in 5 days', '5')).toBeNull();
    expect(counted('Moved 1,200 rows for 1200 users', '1,200')).toBeNull();
    expect(counted('Trained five users', '5')).toBeNull();
    expect(counted('Trained 50 users', '5')).toBeNull();
    expect(counted('Trained 1,200 users', '200')).toBeNull();
    expect(counted('Trained 2.5 users', '5')).toBeNull();
    expect(counted('Moved S3 users', '3')).toBeNull();
    expect(counted('Led 3-5 users', '3')).toBeNull();
    expect(counted('Led 3–5 users', '5')).toBeNull();
    expect(counted('Trained 1200 users', '1,200')).toBe('Trained 1,200 users');
  });

  it('places neither end of a range written with a dash, spaced or not', () => {
    for (const [line, amount] of [
      ['Cut load time by 20 - 30%', '30%'],
      ['Cut load time by 20% – 30%', '30%'],
      ['Cut load time by 20% – 30%', '20%'],
      ['Cut fees by $20 — $30', '$30'],
      ['Cut fees by $20 — $30', '$20'],
    ] as const) {
      expect(byLine(line, amount), `${line} ${amount}`).toBeNull();
    }
    expect(byLine('Cut load time by 30% - a record', '30%')).toBe('30% reduction in load time');
  });

  it('places no number that the line glues to another unit, currency or scale', () => {
    for (const [line, amount] of [
      ['Cut load time by 30%', '30'],
      ['Cut load time by 30 percent', '30'],
      ['Cut load time by 30 pages', '30%'],
      ['Cut load time by $30', '30'],
      ['Cut load time by 30€', '30'],
      ['Cut load time by 30', '$30'],
      ['Cut load time by €30', '$30'],
      ['Cut load time 3x', '3'],
      ['Cut load time by 3 times', '3'],
      ['Cut load time by 1.2k', '1.2'],
      ['Cut load time by $2M', '$2'],
      ['Cut load time by 40min', '40'],
      ['Cut load time by .5', '5'],
    ] as const) {
      expect(byLine(line, amount), line).toBeNull();
    }
    expect(byLine('Cut load time 3x', '3x')).toBe('3x reduction in load time');
    expect(byLine('Cut load time by 30 %', '30%')).toBe('30% reduction in load time');
    expect(byLine('Cut load time by 40min', '40 min')).toBe('40 min reduction in load time');
  });

  it('places a count with a plus as "or more", with whatever unit it has', () => {
    for (const [line, amount, what, wording] of [
      ['Answering 100+ daily emails', '100+', 'daily emails', 'Answering 100+ daily emails'],
      ['Answering 100+ emails', '100+ emails', '', 'Answering 100+ emails'],
      ['Secured $1,000+ in grants', '$1,000+', 'in grants', 'Secured $1,000+ in grants'],
      ['Held 90+% of calls', '90+%', 'of calls', 'Held 90%+ of calls'],
      ['Held 90%+ of calls', '90%+', 'of calls', 'Held 90%+ of calls'],
      ['Held 90+ percent of calls', '90 percent+', 'of calls', 'Held 90%+ of calls'],
      ['Grew calls 3x+ in a year', '3x+', 'in a year', 'calls 3x+ in a year'],
      ['Logged 40 hours+', '40 hours+', '', 'Logged 40+ hours'],
      ['Logged 40+ hours', '40 hours+', 'hours', 'Logged 40+ hours'],
      ['Logged 40 hours+', '40+ hours', '', 'Logged 40+ hours'],
      ['Shipped 5 C++ services', '5', 'C++ services', 'Shipped 5 C++ services'],
    ] as const) {
      expect(said(count(amount, what), line), line).toBe(wording);
    }
    expect(resultOf(count('100+'), 'Answering 100+ users')).toMatchObject({
      value: 100,
      atLeast: true,
    });
    expect(resultOf(count('100'), 'Answering 100 users')).toMatchObject({ atLeast: false });
  });

  it('takes "100+" and "100" for two numbers', () => {
    expect(counted('Answering 100+ users', '100')).toBeNull();
    expect(counted('Answering 100 + users', '100')).toBeNull();
    expect(counted('Answering 100 users', '100+')).toBeNull();
    expect(counted('Answering 100+5 users', '100')).toBeNull();
    expect(counted('Answering 100+5 users', '100+')).toBeNull();
    expect(counted('Held 90%+ of users', '90%')).toBeNull();
    expect(counted('Logged 40 hours+', '40 hours', '')).toBeNull();
    expect(counted('Logged 40 hours', '40 hours+', '')).toBeNull();
    // the plus hides no unit
    expect(counted('Held 90+% of users', '90+')).toBeNull();
    expect(counted('Held 90+ users', '90+%')).toBeNull();
    // each of the two is in one place of its own
    expect(counted('Answering 100+ users for 100 days', '100+')).toBe('Answering 100+ users');
    expect(counted('Answering 100+ users and 100+ more', '100+')).toBeNull();
    const span = (line: string, period: string) => said(count('7', 'users', { period }), line);
    expect(span('Served 7 users over 5+ years', 'over 5+ years')).not.toBeNull();
    expect(span('Served 7 users over 5+ years', 'over 5 years')).toBeNull();
    expect(span('Served 7 users over 5 years', 'over 5+ years')).toBeNull();
    // a field that is not used repeats the value only with its plus
    const line = 'Answering 100+ users';
    expect(said(count('100+', 'users', { from: '100+' }), line)).not.toBeNull();
    expect(said(count('100+', 'users', { from: '100' }), line)).toBeNull();
  });

  it('places no number without the scale word that the line puts after it', () => {
    const budget = 'Ran a $2 million budget';
    expect(counted(budget, '$2', 'budget')).toBeNull();
    expect(counted(budget, '$2', 'million budget')).toBe('Ran a $2 million budget');
    expect(byLine('Cut load time by 3 thousand', '3')).toBeNull();
    expect(byLine('Cut load time by 3 thousand', '3 thousand')).toBe(
      '3 thousand reduction in load time',
    );
    for (const scale of ['hundred', 'billion', 'dozen']) {
      expect(counted(`Served 3 ${scale} users`, '3'), scale).toBeNull();
    }
  });

  it('places no piece of a word or a ratio, such as "7-figure" or "24/7"', () => {
    expect(counted('Closed 7-figure deals', '7', 'deals')).toBeNull();
    expect(counted('Ran a 3-day event', '3', 'event')).toBeNull();
    expect(counted('Gave support 24/7', '24', 'hours')).toBeNull();
    expect(counted('Gave support 24/7', '7', 'days')).toBeNull();
    expect(counted('Held 3:1 reviews', '1', 'reviews')).toBeNull();
    expect(counted('Held 3:1 reviews', '3', 'reviews')).toBeNull();
    expect(counted('Fixed step 3: reached 40 users', '40')).toBe('reached 40 users');
  });

  it('places no change that the line states as the value it went to', () => {
    expect(byLine('Cut load time to 30%', '30%')).toBeNull();
    expect(byLine('Cut load time by 40 to 30%', '30%')).toBeNull();
    expect(byLine('Changes led to a 30% cut in load time', '30%')).not.toBeNull();
    // a range and a count say "to" of their own
    expect(said(range('40', '5'), 'Cut load time from 40 to 5')).not.toBeNull();
    expect(counted('Grew the base to 40 users', '40')).toBe('base to 40 users');
  });

  it('places no change or range with "or more"', () => {
    for (const [line, amount] of [
      ['Cut load time by 50%+', '50%+'],
      ['Cut load time by 50%+', '50%'],
      ['Cut load time by 50+%', '50+%'],
      ['Cut load time by 50+%', '50%'],
      ['Cut load time by 50 percent+', '50%'],
    ] as const) {
      expect(byLine(line, amount), `${line} ${amount}`).toBeNull();
    }
    expect(said(range('40+ min', '5 min'), 'Cut load time from 40+ min to 5 min')).toBeNull();
    expect(said(range('40 min', '5 min'), 'Cut load time from 40+ min to 5 min')).toBeNull();
  });

  it('places no change or range with a hedge before an amount', () => {
    for (const hedge of [
      'about',
      'Around',
      'approximately',
      'over',
      'under',
      'nearly',
      'almost',
      'more than',
      'less than',
      'up to',
      'at least',
      'roughly',
      'some',
      'about a',
      '~',
      '≈',
      '>',
    ]) {
      expect(byLine(`Cut load time by ${hedge} 30%`, '30%'), hedge).toBeNull();
    }
    expect(byLine('Cut load time by ~30%', '30%')).toBeNull();
    expect(byLine('Cut load time by about $30', '$30')).toBeNull();
    expect(byLine('Cut load time by a 30% margin', '30%')).toBe('30% reduction in load time');
    const to = range('40 min', '5 min');
    expect(said(to, 'Cut load time from about 40 min to 5 min')).toBeNull();
    expect(said(to, 'Cut load time from 40 min to under 5 min')).toBeNull();
    expect(said(to, 'Cut load time from 40 min to 5 min over a year')).toBe(
      'load time from 40 min to 5 min',
    );
  });

  it('places no change or range with a hedge of more than one word, or an inexact one', () => {
    for (const hedge of [
      'approx.',
      'approx',
      'an estimated',
      'est.',
      'circa',
      'as much as',
      'as many as',
      'as high as',
      'as little as',
      'as low as',
      'upwards of',
      'close to',
      'in excess of',
      'north of',
      'just shy of',
      'an average of',
      'near',
      'virtually',
      'a projected',
      'below',
      'within',
      'between 20 and',
      '≥',
      '±',
    ]) {
      expect(byLine(`Cut load time by ${hedge} 30%`, '30%'), hedge).toBeNull();
    }
  });

  it('places no number that a word after it makes inexact', () => {
    for (const after of ['or more', 'or so', 'or better', 'on average', '-ish']) {
      expect(byLine(`Cut load time by 30% ${after}`, '30%'), after).toBeNull();
    }
    expect(said(range('40', '5 min'), 'Cut load time from 40 to 5 min or less')).toBeNull();
    expect(counted('Served 40 or more users', '40')).toBeNull();
    expect(counted('Served 40 users or so', '40')).toBeNull();
    expect(counted('Served 40 users or teams', '40')).toBe('Served 40 users');
  });

  it("keeps a count's hedge of several words in its lead-in", () => {
    for (const [line, lead] of [
      ['Served upwards of 40 users', 'Served upwards of'],
      ['Served as many as 40 users', 'Served as many as'],
      ['Served an average of 40 users', 'Served an average of'],
      ['Answered within 40 users', 'Answered within'],
      ['Led a team of 40 users', 'of'],
    ] as const) {
      expect(counted(line, '40'), line).toBe(`${lead} 40 users`);
    }
  });

  it('places no change with a value that was reached, and not an amount of change', () => {
    for (const before of [
      'to just',
      'to only',
      'to a mere',
      'to a low of',
      'at',
      'from',
      'reaching',
      'and achieved',
      'hitting a',
      'for an uptime of',
      '->',
    ]) {
      expect(byLine(`Cut load time ${before} 30%`, '30%'), before).toBeNull();
    }
    for (const line of [
      'Changes led to a 30% cut in load time',
      'Achieved a 30% reduction in load time',
      'Achieved 30% faster load time',
      'Got a reduction of 30% in load time',
      'Led to 30% savings',
    ]) {
      expect(byLine(line, '30%'), line).not.toBeNull();
    }
  });

  it('places a range only where the line says what it went to', () => {
    const to = range('40 min', '5 min');
    for (const line of [
      'Cut load time from 40 min to 5 min',
      'Cut load time from 40 min to just 5 min',
      'Cut load time, to 5 min from 40 min',
      'Cut load time: 40 min → 5 min',
      'Cut load time: 40min->5min',
    ]) {
      expect(said(to, line), line).toBe('load time from 40 min to 5 min');
    }
    // swapped, or two numbers that are no range
    expect(said(range('5 min', '40 min'), 'Cut load time from 40 min to 5 min')).toBeNull();
    expect(said(range('5 min', '40 min'), 'Cut load time, to 5 min from 40 min')).toBeNull();
    expect(said(range('40', '5'), 'Trained 40 staff on 5 tools')).toBeNull();
  });

  it('places no number beside an abbreviated scale or another currency', () => {
    for (const line of [
      'Raised $2 M in funding',
      'Raised $2 K in funding',
      'Raised $2 bn in funding',
    ]) {
      expect(counted(line, '$2', 'in funding'), line).toBeNull();
    }
    for (const line of ['Raised ₹2 in funding', 'Raised CHF 2 in funding', 'Raised 2 CHF now']) {
      expect(counted(line, '2', 'in funding'), line).toBeNull();
    }
    expect(counted('Ran 2 meetings', '2', 'meetings')).toBe('Ran 2 meetings');
    // names that only start like a scale or a currency
    for (const what of ['B2B clients', 'M&A deals', 'K-12 schools', 'CAD drawings']) {
      expect(counted(`Handled 40 ${what}`, '40', what), what).toBe(`Handled 40 ${what}`);
    }
    expect(byLine('Cut load time by 2 min', '2 min')).not.toBeNull();
  });

  it('places no result with a number that the line does not state', () => {
    const line = 'Cut tier 2 load time by 30% in 6 months';
    const tier = { subject: 'tier 2 load time', period: 'in 6 months' };
    expect(said(change('30%', tier), line)).toBe('30% reduction in tier 2 load time in 6 months');
    expect(said(change('20%', tier), line)).toBeNull();
    expect(said(change('30%', { period: 'in 9 months' }), line)).toBeNull();
    expect(said(change('30%', { subject: 'tier 3 load time' }), line)).toBeNull();
    expect(said(change('30%', { period: 'in six months' }), line)).toBeNull();
    expect(said(count('6', 'months of 40'), line)).toBeNull();
    expect(said(range('30%', '20%'), line)).toBeNull();
  });

  it('places no result that fills a field its kind does not use with something else', () => {
    const line = 'Cut load time of 40 pages from 50 to 30 by 20';
    for (const result of [
      change('20', { from: '50' }),
      change('20', { to: '30' }),
      change('20', { what: 'pages' }),
      range('50', '30', { amount: '20' }),
      range('50', '30', { what: 'of pages' }),
      range('50', '30', { direction: 'increase' }),
      range('50', '30', { direction: 'down' }),
      count('40', 'pages', { direction: 'decrease' }),
      count('40', 'pages', { subject: 'load time' }),
      count('40', 'pages', { from: '50' }),
      count('40', 'pages', { to: '30' }),
    ]) {
      expect(resultOf(result, line), JSON.stringify(result)).toBeNull();
    }
  });

  it('keeps a result whose unused field only repeats a kept value', () => {
    const line = 'Cut load time of 40 pages from 50 to 30 by 20';
    for (const result of [
      change('20', { from: '20', what: 'Load  time' }),
      range('50', '30', { amount: '30', what: 'load time', direction: ' decrease ' }),
      count('40', 'pages', { subject: 'Pages', from: '40' }),
      count('40 pages', '', { subject: 'pages' }),
    ]) {
      expect(resultOf(result, line), JSON.stringify(result)).not.toBeNull();
    }
  });

  it('keeps the parts of each kind, and places no unknown direction', () => {
    const line = 'Cut load time by 30% from 40 min to 5 min for 1,200 users';
    const id = expect.any(String) as string;
    expect(resultOf(change('30%', { period: ' ' }), line)).toEqual({
      id,
      type: 'change',
      direction: 'decrease',
      subject: 'load time',
      by: 30,
      unit: '%',
      period: null,
    });
    expect(resultOf(range('40 min', '5 min'), line)).toEqual({
      id,
      type: 'from_to',
      subject: 'load time',
      from: 40,
      to: 5,
      unit: 'min',
      period: null,
    });
    expect(resultOf(count('1,200'), line)).toEqual({
      id,
      type: 'count',
      lead: 'for',
      value: 1200,
      atLeast: false,
      unit: null,
      what: 'users',
      period: null,
    });
    expect(resultOf(change('30%', { direction: 'down' }), line)).toBeNull();
    expect(resultOf(change('30%', { subject: '' }), line)).toBeNull();
  });

  it('reads a long line in no time', () => {
    const started = Date.now();
    for (const line of ['~'.repeat(1000), '5 '.repeat(500), `${'$ '.repeat(499)}5`]) {
      for (let i = 0; i < 100; i += 1) {
        resultOf(change(`5${' x'.repeat(2000)}!`), line);
        resultOf(count('5', 'x'.repeat(5000)), line);
      }
    }
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
