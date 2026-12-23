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

// a result in words, or null when it isn't placed: the first wording of a change, and the one without a verb
// for the rest
const said = (result: StatedResult, line: string) => {
  const metric = resultOf(result, line);
  return metric && wordingsOf(metric).at(metric.type === 'change' ? 0 : -1);
};
const byLine = (line: string, amount: string) => said(change(amount), line);
const counted = (line: string, amount: string, what = 'users') => said(count(amount, what), line);

describe('resultOf', () => {
  it('places a change only where its verb starts the line', () => {
    for (const line of [
      'Cut load time by 30%',
      'Cut load time by 30% for admins',
      'Cut load time by 30%.',
      'CUT  Load\ttime BY 30%',
    ]) {
      expect(resultOf(change('30%'), line), line).toMatchObject({ by: 30, unit: '%' });
    }
    for (const line of [
      'Failed to cut load time by 30%',
      'Never cut load time by 30%',
      'Tuned queries and cut load time by 30%',
      'Added an index (cut load time by 30%)',
    ]) {
      expect(resultOf(change('30%'), line), line).toBeNull();
    }
  });

  it('places a range only where a verb of the table that agrees with it starts the line', () => {
    for (const line of [
      'Cut load time from 40 min to 5 min with a cache',
      'Reducing load time from 40 min to 5 min',
    ]) {
      expect(said(range('40 min', '5 min'), line), line).toBe('load time from 40 min to 5 min');
    }
    for (const line of [
      'Load time from 40 min to 5 min',
      'Shortened load time from 40 min to 5 min',
      'Never cut load time from 40 min to 5 min',
      'Cut page load time from 40 min to 5 min',
      'Added a cache that took load time from 40 min to 5 min',
      // the line's verb says the opposite of the values
      'Raised load time from 40 min to 5 min',
    ]) {
      expect(resultOf(range('40 min', '5 min'), line), line).toBeNull();
    }
    const failed = range('40 min', '5 min', { subject: 'Failed to cut load time' });
    expect(resultOf(failed, 'Failed to cut load time from 40 min to 5 min')).toBeNull();
  });

  it('words a change or a range in the order of its line, so a second clause moves no number', () => {
    for (const subject of [
      'load time as sales grew',
      'load time after raising sales',
      'load time and errors',
    ]) {
      for (const [result, tail] of [
        [change('30%', { subject }), 'by 30%'],
        [range('40', '5', { subject }), 'from 40 to 5'],
      ] as const) {
        const metric = resultOf(result, `Cut ${subject} ${tail}`)!;
        for (const wording of wordingsOf(metric)) {
          expect(wording.endsWith(`${subject} ${tail}`), wording).toBe(true);
        }
      }
    }
  });

  it('places a count at the start, the middle and the end of a line', () => {
    for (const [line, wording] of [
      ['Serving 40 users in 3 sites', 'Serving 40 users'],
      ['Built an app serving 40 users, in Go', 'Built an app serving 40 users'],
      ['Built an app serving 40 users.', 'Built an app serving 40 users'],
    ] as const) {
      expect(counted(line, '40'), line).toBe(wording);
    }
  });

  it('takes every piece from the line, not from the reply', () => {
    const line = 'Cut Load  Time by 30 Minutes In 6 Months';
    const result = change('30 MINUTES', { subject: 'load time', period: 'in 6 months' });
    expect(resultOf(result, line)).toMatchObject({
      subject: 'Load Time',
      unit: 'Minutes',
      period: 'In 6 Months',
    });
    expect(resultOf(count('40', 'USERS'), 'Serves 40 Users')).toMatchObject({
      lead: 'Serves',
      what: 'Users',
    });
  });

  it('reads an amount of the listed shapes', () => {
    for (const [amount, written] of [
      ['35%', '35%'],
      ['$250,000', '$250,000'],
      ['€40', '€40'],
      ['£300', '£300'],
      ['50 minutes', '50 minutes'],
      ['1 hour', '1 hour'],
      ['200 ms', '200 ms'],
      ['2 GB', '2 GB'],
      ['3x', '3x'],
      ['2.5', '2.5'],
      ['2,400', '2,400'],
    ] as const) {
      expect(byLine(`Cut load time by ${amount}`, amount), amount).toBe(
        `reduced load time by ${written}`,
      );
    }
  });

  it('places no amount of another shape', () => {
    for (const amount of [
      '',
      'half',
      '1.2k',
      '$2M',
      '$ 2',
      '200ms',
      '40€',
      'USD 5',
      '35 percent',
      '30 %',
      '30 pages',
      '30 +',
      '30++',
      '$30%',
      '$30 min',
      'about 30',
      '3 times',
      '12,00',
      '-5',
      '.5',
      '0',
    ]) {
      expect(byLine(`Cut load time by ${amount}`, amount), amount).toBeNull();
    }
  });

  it('places no amount that a number would not write back with the digits of its line', () => {
    for (const [line, result] of [
      // more digits than a number holds
      ['Reached 99.999999999999999% test coverage', count('99.999999999999999%', 'test coverage')],
      ['Cut load time by 30.0000000000000001%', change('30.0000000000000001%')],
      [
        'Cut load time from 40.000000000000000001 min to 5 min',
        range('40.000000000000000001 min', '5 min'),
      ],
      [
        'Cut load time from 40 min to 4.9999999999999999999 min',
        range('40 min', '4.9999999999999999999 min'),
      ],
      ['Served 1,234,567,890.12345678 users', count('1,234,567,890.12345678')],
      // zeros that the number format leaves out
      ['Cut load time by 2.50%', change('2.50%')],
      ['Served 007 users', count('007')],
    ] as const) {
      expect(resultOf(result, line), line).toBeNull();
    }
    // commas are no digits
    for (const [amount, written] of [
      ['1200', '1,200'],
      ['1,234.5', '1,234.5'],
      ['0.0000001', '0.0000001'],
    ] as const) {
      expect(byLine(`Cut load time by ${amount}`, amount), amount).toBe(
        `reduced load time by ${written}`,
      );
    }
  });

  it('takes the direction of a change from its verb', () => {
    for (const [verbs, direction, other] of [
      ['Reduced Cut Lowered Reducing Cutting Lowering', 'decrease', 'increase'],
      ['Increased Raised Grew Increasing Raising Growing', 'increase', 'decrease'],
    ] as const) {
      for (const verb of verbs.split(' ')) {
        const line = `${verb} load time by 30%`;
        for (const given of [direction, '']) {
          expect(resultOf(change('30%', { direction: given }), line), line).toMatchObject({
            direction,
          });
        }
        expect(resultOf(change('30%', { direction: other }), line), line).toBeNull();
        expect(resultOf(change('30%', { direction: 'down' }), line), line).toBeNull();
      }
    }
    for (const verb of ['Reduce', 'Reduces', 'Improved', 'Shortcut']) {
      expect(byLine(`${verb} load time by 30%`, '30%'), verb).toBeNull();
    }
  });

  it('places a change or range only where the line goes on in a listed way', () => {
    for (const after of [
      '',
      ',',
      '.',
      ';',
      ')',
      ...'by in within for through using with while across after over during'
        .split(' ')
        .map((word) => ` ${word} it`),
    ]) {
      expect(byLine(`Cut load time by 30%${after}`, '30%'), after).not.toBeNull();
    }
    for (const after of [
      ' of users',
      ' or more',
      ' on average',
      ' inside',
      ' and 30 more',
      ', and 30 more',
      '; plus 30',
      ', saving a lot',
      '. Then more',
      ', 30 minutes',
      ' - 40%',
      '+',
      '-ish',
    ]) {
      expect(byLine(`Cut load time by 30%${after}`, '30%'), after).toBeNull();
      expect(
        said(range('40 min', '5 min'), `Cut load time from 40 min to 5 min${after}`),
        after,
      ).toBeNull();
    }
  });

  it('places a range only with the same unit on both sides', () => {
    for (const [from, to] of [
      ['$40', '$5'],
      ['40%', '5%'],
      ['40', '5'],
    ] as const) {
      const line = `Cut load time from ${from} to ${to}`;
      expect(said(range(from, to), line), line).toBe(`load time from ${from} to ${to}`);
    }
    for (const [from, to] of [
      ['40', '5 min'],
      ['40 min', '5'],
      ['1 hour', '2 hours'],
      ['$40', '€5'],
      ['5', '5'],
      ['40+', '5'],
    ] as const) {
      const line = `Cut load time from ${from} to ${to}`;
      expect(said(range(from, to), line), line).toBeNull();
    }
  });

  it("keeps all of the line before a count's number as its lead-in", () => {
    for (const [line, lead, amount, what] of [
      ['Serves 40 users', 'Serves', '40', 'users'],
      ['Failed to migrate 40 services', 'Failed to migrate', '40', 'services'],
      ['Never served 40 users', 'Never served', '40', 'users'],
      ['Expected to support 40 users', 'Expected to support', '40', 'users'],
      [
        'Built an inventory API that serves 2,400 stores',
        'Built an inventory API that serves',
        '2,400',
        'stores',
      ],
      ['Handled a maximum of 40 calls', 'Handled a maximum of', '40', 'calls'],
      ['Answered ~ 40 calls', 'Answered ~', '40', 'calls'],
      ['Cut load time by an hour and 30 minutes', 'Cut load time by an hour and', '30', 'minutes'],
      ['Cut load time by an hour or 30 minutes', 'Cut load time by an hour or', '30', 'minutes'],
    ] as const) {
      expect(resultOf(count(amount, what), line), line).toMatchObject({ lead });
      expect(counted(line, amount, what), line).toBe(line);
    }
  });

  it('places no result that would cut a bracket or a quotation mark from its partner', () => {
    for (const [line, result] of [
      ['Hosted meetups (for 40 users)', count('40')],
      ['Hosted meetups (for 40 users in town)', count('40')],
      ['Shipped it :) for 40 users', count('40')],
      ['Served 40 users (EU)', count('40', 'users (EU')],
      ['Served 40 users in prod (so far)', count('40', 'users', { period: 'in prod (so far' })],
      ['Cut load time (down by 30%)', change('30%', { subject: 'load time (down' })],
      ['Cut load time (now from 40 to 5)', range('40', '5', { subject: 'load time (now' })],
    ] as const) {
      expect(resultOf(result, line), line).toBeNull();
    }
    // any other bracket or quotation mark, paired or not
    for (const [open, close] of [
      ['[', ']'],
      ['{', '}'],
      ['（', '）'],
      ['「', '」'],
      ['"', '"'],
      ["'", "'"],
      ['‘', '’'],
      ['‚', '‘'],
      ['“', '”'],
      ['„', '“'],
      ['«', '»'],
      ['»', '«'],
      ['‹', '›'],
      ['”', '”'],
    ] as const) {
      const line = `Ran the ${open}top 40 users in town${close} push`;
      expect(counted(line, '40'), line).toBeNull();
    }
    for (const [line, result] of [
      ['Built the team’s API serving 40 users', count('40')],
      ["Built the users' API serving 40 users", count('40')],
      ['Served 40 users (EU)', count('40', 'users (EU)')],
      ['Cut load time (TTI) by 30%', change('30%', { subject: 'load time (TTI)' })],
    ] as const) {
      expect(resultOf(result, line), line).not.toBeNull();
    }
    expect(counted('Built an API (Go (with SQL)) serving 40 users', '40')).not.toBeNull();
  });

  it('places a lead-in only as long as its field holds', () => {
    const lead = (length: number) => `Served ${'x'.repeat(length - 'Served '.length)}`;
    expect(resultOf(count('40'), `${lead(60)} 40 users`)).toMatchObject({ lead: lead(60) });
    expect(resultOf(count('40'), `${lead(61)} 40 users`)).toBeNull();
  });

  it("places no count with nothing before its number, another number or a mark that isn't apart", () => {
    for (const line of [
      '40 users',
      '(40 users)',
      'Hosted a meetup (40 users)',
      'Answered ~40 users',
      'Served 20 - 40 users',
      'Served 20-40 users',
      'Served 20 to 40 users',
      'Served twenty to 40 users',
      'Served between 20 and 40 users',
      'Served $40 users',
      'Served 140 users',
    ]) {
      expect(counted(line, '40'), line).toBeNull();
    }
  });

  it('keeps the currency, percentage, factor or "or more" of a count, and no other unit', () => {
    for (const [line, amount, what] of [
      ['Secured $50,000 in grants', '$50,000', 'in grants'],
      ['Answering 100+ daily emails', '100+', 'daily emails'],
      ['Secured $1,000+ in grants', '$1,000+', 'in grants'],
      ['Reached 90% test coverage', '90%', 'test coverage'],
      ['Delivered 3x throughput', '3x', 'throughput'],
      ['Logged 40+ hours', '40+', 'hours'],
      ['Maintained 90%+ test coverage', '90%+', 'test coverage'],
      ['Delivered 3x+ throughput', '3x+', 'throughput'],
    ] as const) {
      expect(said(count(amount, what), line), line).toBe(line);
    }
    expect(resultOf(count('100+'), 'Answering 100+ users')).toMatchObject({
      value: 100,
      atLeast: true,
    });
    expect(counted('Logged 40 hours in May', '40 hours', 'in May')).toBeNull();
    expect(counted('Served 2,400 clinics', '2,400 clinics', '')).toBeNull();
    expect(counted('Served 40 users', '40', '')).toBeNull();
    expect(byLine('Cut load time by 30+%', '30+%')).toBeNull();
    expect(byLine('Cut load time by 30%+', '30%+')).toBeNull();
    for (const amount of ['90+%+', '90%++', '$90%+']) {
      expect(counted(`Kept ${amount} users`, amount), amount).toBeNull();
    }
    expect(byLine('Cut load time by 30+', '30+')).toBeNull();
  });

  // one for each finding of the reviews of this module
  it.each<[string, StatedResult]>([
    // a unit in the line that the result changes or drops
    ['Cut load time from 2 hours to 5 minutes', range('2', '5 minutes')],
    ['Cut load time by 30 minutes', change('30')],
    // either end of a range with a dash
    ['Cut load time by 20 ms - 30 ms', change('20 ms')],
    ['Cut load time by 20 ms - 30 ms', change('30 ms')],
    // the opposite of the line's verb
    ['Reduced load time by 30%', change('30%', { direction: 'increase' })],
    // a hedge
    ['Cut load time by approx. 30%', change('30%')],
    ['Cut load time by as much as 30%', change('30%')],
    ['Cut load time by upwards of 30%', change('30%')],
    ['Cut load time by an estimated 30%', change('30%')],
    // where something ended up
    ['Cut load time to just 2%', change('2%')],
    ['Cut load time to a mere 2%', change('2%')],
    // a scale or a currency beside the number
    ['Raised $2 M in funding', count('$2', 'in funding')],
    ['Raised ₹2 in funding', count('2', 'in funding')],
    ['Ran a $2 million budget', count('$2', 'budget')],
    // a range the other way round
    ['Cut load time from 40 min to 5 min', range('5 min', '40 min')],
    // a unit or a number that would be dropped
    ['Secured $50,000 in grants', count('50,000', 'in grants')],
    ['Cut load time by 30%', change('30%', { what: 'per user' })],
    ['Cut load time from 40 to 20 by 3', range('40', '20', { amount: '3' })],
    // a word before the verb that turns it round
    ['Failed to cut load time by 30%', change('30%')],
    // a rate or an "or more" after what was counted
    ['Saved 40 hours per week', count('40', 'hours')],
    ['Supported 40 active users or more', count('40', 'active users')],
    ['Served 40 users or so', count('40')],
    // a quantity of two parts, cut to the first
    ['Cut load time by 2 hours and 30 minutes', change('2 hours')],
    ['Cut load time by 2 hours, 30 minutes', change('2 hours')],
    ['Cut load time from 3 hours to 1 hours and 30 minutes', range('3 hours', '1 hours')],
    // the other half of a quantity, or of a range
    ['Cut load time by 2 hours and 30 minutes', count('30', 'minutes')],
    ['Cut load time by two hours plus 30 minutes', count('30', 'minutes')],
    ['Led 3 teams serving 40 users', count('40')],
    // any verb or negation before a range's subject
    [
      'Failed to cut load time from 40 min to 5 min',
      range('40 min', '5 min', { subject: 'Failed to cut load time' }),
    ],
    // two parts joined after a comma or a semicolon
    ['Cut load time by 2 hours, and 30 minutes', change('2 hours')],
    ['Cut load time by 2 hours; plus 30 minutes', change('2 hours')],
    ['Logged 2 shifts, and 30 minutes', count('2', 'shifts')],
    // a hedge after a comma
    ['Cut load time by 30%, or so', change('30%')],
  ])('leaves out "%s", a review finding', (line, result) => {
    expect(resultOf(result, line)).toBeNull();
  });

  it.each<[string, StatedResult]>([
    ['Cut load time by 30 seconds', change('30')],
    ['Cut load time by 30% of users', change('30%')],
    ['Cut load time by 30-40%', change('30')],
    ['Cut load time by 30-40%', change('40%')],
    ['Cut load time by about 30%', change('30%')],
    ['Cut load time from 40 min to 5 min - 6 min', range('40 min', '5 min')],
    ['Cut load time by 1.5 seconds', change('1')],
    ['Cut load time by 1,200', change('1')],
    ['Cut load time by 300', change('30')],
    ['Cut load time by $30', change('30')],
    ['Cut load time by 30%', change('30')],
    ['Cut load time to 30%', change('30%')],
    ['Cut load time for admins by 30%', change('30%')],
    ['Cut download time by 30%', change('30%')],
    ['Shortcut load time by 30%', change('30%')],
    ['Cut load time by 30% and cut load time by 30%', change('30%')],
    ['Cut load time, to 5 min from 40 min', range('40 min', '5 min')],
    ['Cut download from 40 min to 5 min', range('40 min', '5 min', { subject: 'load' })],
    ['Closed 7-figure deals', count('7', 'deals')],
    ['Gave support 24/7', count('24', 'hours')],
    ['Trained 15 users', count('5')],
    ['Trained 1,200 users', count('200')],
    ['Trained 40 user-facing teams', count('40', 'user')],
    ['Trained 40 usersets', count('40')],
    ['Logged 40 hours+', count('40', 'hours')],
    ['Answering 100+ users', count('100')],
    ['Answering 100 users', count('100+')],
    ['Trained 5 users and hired 5 users', count('5')],
  ])('leaves out "%s", a near miss', (line, result) => {
    expect(resultOf(result, line)).toBeNull();
  });

  it('keeps a time span only where the line states it word for word right after the result', () => {
    const span = (line: string, period: string) =>
      resultOf(count('7', 'users', { period }), line)?.period;
    expect(span('Served 7 users over 5 years', 'over 5 years')).toBe('over 5 years');
    for (const [line, period] of [
      // from another clause, or not right after the result
      ['Served 7 users, for admins, in 6 months', 'in 6 months'],
      ['In the spring, served 7 users', 'In the spring'],
      ['Served 7 users, over 5 years', 'over 5 years'],
      ['Served 7 users', ' '],
      ['Served 7 users over 5 years', 'in 5 years'],
      ['Served 7 users over 5 years', 'over five years'],
      ['Served 7 users over 5+ years', 'over 5'],
      ['Served 7 users over 5.5 years', 'over 5'],
      ['Served 7 users in 1 year and 6 months', 'in 1 year'],
      ['Served 7 users in 1 year, 6 months', 'in 1 year'],
      ['Served 7 users in 2 weeks of launch', 'in 2 weeks'],
    ] as const) {
      expect(span(line, period), `${line}: ${period}`).toBeNull();
    }
  });

  it('places no result that fills a field its kind does not use with something else', () => {
    const changed = 'Cut load time by 20';
    const ranged = 'Cut load time from 50 to 30';
    const tallied = 'Read 40 pages';
    for (const [line, result] of [
      [changed, change('20', { from: '50' })],
      [changed, change('20', { to: '30' })],
      [changed, change('20', { what: 'pages' })],
      [ranged, range('50', '30', { amount: '20' })],
      [ranged, range('50', '30', { what: 'of pages' })],
      [ranged, range('50', '30', { direction: 'increase' })],
      [ranged, range('50', '30', { direction: 'down' })],
      [tallied, count('40', 'pages', { direction: 'decrease' })],
      [tallied, count('40', 'pages', { subject: 'load time' })],
      [tallied, count('40', 'pages', { from: '50' })],
      [tallied, count('40', 'pages', { to: '30' })],
    ] as const) {
      expect(resultOf(result, line), JSON.stringify(result)).toBeNull();
    }
    for (const [line, result] of [
      [changed, change('20', { from: '20', what: 'Load  time' })],
      [ranged, range('50', '30', { amount: '30', what: 'load time', direction: ' decrease ' })],
      [tallied, count('40', 'pages', { subject: 'Pages', from: '40' })],
    ] as const) {
      expect(resultOf(result, line), JSON.stringify(result)).not.toBeNull();
    }
  });

  it('keeps the parts of each kind', () => {
    const line = 'Cut load time by 30%';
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
    expect(resultOf(range('40 min', '5 min'), 'Cut load time from 40 min to 5 min')).toEqual({
      id,
      type: 'from_to',
      subject: 'load time',
      from: 40,
      to: 5,
      unit: 'min',
      period: null,
    });
    expect(resultOf(count('1,200'), 'Serving 1,200 users')).toEqual({
      id,
      type: 'count',
      lead: 'Serving',
      value: 1200,
      atLeast: false,
      unit: null,
      what: 'users',
      period: null,
    });
    expect(resultOf(change('30%', { subject: '' }), line)).toBeNull();
  });

  it('reads text with pattern characters as text, and long input in no time', () => {
    expect(said(change('30%', { subject: 'C++ (.*) time' }), 'Cut C++ (.*) time by 30%')).toBe(
      'reduced C++ (.*) time by 30%',
    );
    expect(said(change('30%', { subject: '.*' }), 'Cut load time by 30%')).toBeNull();
    // a reply may state a text of any length
    const long = 'x'.repeat(200_000);
    const line2 = 'Cut load time by 30%';
    expect(said(change('30%', { subject: long }), line2)).toBeNull();
    expect(said(count('30%', long), line2)).toBeNull();
    expect(resultOf(change('30%', { period: long }), line2)).toMatchObject({ period: null });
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
