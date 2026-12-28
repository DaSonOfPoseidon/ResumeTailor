import { TestBed } from '@angular/core/testing';
import type { FactPayload, Metric } from '@resumetailor/shared';
import { FactChanges, notCarried } from './fact-changes';

type Job = Extract<FactPayload, { kind: 'employment' }>;
type Line = Extract<FactPayload, { kind: 'accomplishment' }>;
type School = Extract<FactPayload, { kind: 'education' }>;

const job = (fields: Partial<Job> = {}): Job => ({
  kind: 'employment',
  schemaVersion: 1,
  title: 'Dispatcher',
  employer: 'Northwind',
  location: null,
  period: { start: '2020', end: 'present' },
  ...fields,
});
const result = (value: number): Metric => ({
  type: 'count',
  id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01',
  lead: 'serving',
  value,
  atLeast: false,
  unit: null,
  what: 'users',
  period: null,
});
const line = (fields: Partial<Line> = {}): Line => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Sorted the mail',
  use: 'free',
  action: 'sorted',
  object: 'the mail',
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
  ...fields,
});
const school = (period: School['period']): School => ({
  kind: 'education',
  schemaVersion: 1,
  institution: 'Example College',
  credential: 'BSc',
  field: null,
  period,
});

function show(before: FactPayload, after: FactPayload) {
  const fixture = TestBed.createComponent(FactChanges);
  fixture.componentRef.setInput('before', before);
  fixture.componentRef.setInput('after', after);
  fixture.componentRef.setInput('beforeLabel', 'In use now');
  fixture.componentRef.setInput('afterLabel', 'After you approve');
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const said = (element: Element) => element.textContent!.replace(/\s+/g, ' ').trim();
  // a cell as its values, without the label that stands before them where the rows are stacked
  const cell = (element: Element) => Array.from(element.querySelectorAll('.value'), said);
  const rows = (group: 'changed' | 'same') =>
    Array.from(root.querySelectorAll(`tbody.${group} tr[data-test="field"]`), (row) => [
      said(row.querySelector('th')!),
      ...Array.from(row.querySelectorAll('td'), cell),
    ]);
  return { root, rows, said };
}

describe('FactChanges', () => {
  it('heads two columns with what it compares, and each row with its field', () => {
    const { root, said } = show(job(), job({ location: 'Springfield' }));
    expect(Array.from(root.querySelectorAll('thead th[scope="col"]'), said)).toEqual([
      'Field',
      'In use now',
      'After you approve',
    ]);
    expect(root.querySelectorAll('tbody th[scope="row"]').length).toBeGreaterThan(0);
  });

  it('says in words what is added, changed and removed, before what stays the same', () => {
    const { root, rows } = show(
      job({ location: 'Springfield', title: null }),
      job({ employer: 'Northwind Traders', title: 'Clerk' }),
    );
    expect(rows('changed')).toEqual([
      ['Title Added', ['Not stated'], ['Clerk']],
      ['Employer Changed', ['Northwind'], ['Northwind Traders']],
      ['Location Removed', ['Springfield'], ['Not stated']],
    ]);
    expect(rows('same')).toEqual([['Dates', ['2020 to present']]]);
    expect(root.querySelector('tbody.same th[scope="rowgroup"]')!.textContent!.trim()).toBe(
      'Stays the same',
    );
    expect(root.querySelector('[data-test="no-change"]')).toBeNull();
    const groups = Array.from(root.querySelectorAll('tbody'), ({ className }) => className);
    expect(groups).toEqual(['changed', 'same']);
  });

  it('marks the new values of a list, and names those that are gone', () => {
    const { rows } = show(
      line({ skills: ['Excel', 'Outlook'], metrics: [result(40)] }),
      line({ skills: ['Excel', 'Word'], metrics: [result(60)] }),
    );
    expect(rows('changed')).toEqual([
      [
        'Results Changed',
        ['serving 40 users'],
        ['Added: serving 60 users', 'Removed: serving 40 users'],
      ],
      ['Skills Changed', ['Excel', 'Outlook'], ['Excel', 'Added: Word', 'Removed: Outlook']],
    ]);
  });

  it('marks a list that is new, and one that is emptied', () => {
    const { rows } = show(line({ skills: ['Excel'] }), line({ metrics: [result(40)] }));
    expect(rows('changed')).toEqual([
      ['Results Added', ['Not stated'], ['Added: serving 40 users']],
      ['Skills Removed', ['Excel'], ['Removed: Excel']],
    ]);
  });

  it('counts equal values of a list, so that none is swallowed', () => {
    const { rows } = show(line({ skills: ['Go'] }), line({ skills: ['Go', 'Go'] }));
    expect(rows('changed')).toEqual([['Skills Changed', ['Go'], ['Go', 'Added: Go']]]);
  });

  it('leaves out a field that neither side states', () => {
    const { root } = show(job(), job());
    expect(root.textContent).not.toContain('Location');
  });

  it.each([
    ['a job as it is', job(), job()],
    ['lists in another order', line({ skills: ['a', 'b'] }), line({ skills: ['b', 'a'] })],
    [
      'the one date of a school at either end',
      school({ start: '2019', end: null }),
      school({ start: null, end: '2019' }),
    ],
  ])('says that nothing changes, for %s', (_, before, after) => {
    const { root, rows, said } = show(before, after);
    expect(said(root.querySelector('[data-test="no-change"]')!)).toBe(
      'Nothing that it states changes.',
    );
    expect(rows('changed')).toEqual([]);
    expect(rows('same').length).toBeGreaterThan(0);
  });

  it('shows what a fact states as text', () => {
    const { root } = show(job(), job({ title: '<b>Lead</b>' }));
    expect(root.textContent).toContain('<b>Lead</b>');
    expect(root.querySelector('b')).toBeNull();
  });
});

describe('notCarried', () => {
  const lost = (result: FactPayload, double: FactPayload) =>
    notCarried(result, double).map(({ name, values }) => [name, ...values]);
  const degree = (credential: string, field: string | null): School => ({
    ...school({ start: null, end: '2019' }),
    credential,
    field,
  });

  it('names each thing that the double states and the result doesn’t', () => {
    expect(
      lost(
        line({ skills: ['Excel'], metrics: [result(40)] }),
        line({ use: 'quote_only', skills: ['Excel', 'Word'], metrics: [result(60)] }),
      ),
    ).toEqual([
      ['Results', 'serving 60 users'],
      ['Skills', 'Word'],
      ['Use', 'Quote only'],
    ]);
  });

  it.each<[string, FactPayload, FactPayload]>([
    [
      'a year that the result gives with its month',
      job({ period: { start: '2020-03', end: '2021-05' } }),
      job({ period: { start: '2020', end: '2021' } }),
    ],
    [
      'a date where the result states both',
      job({ period: { start: '2020', end: 'present' } }),
      job({ period: { start: null, end: 'present' } }),
    ],
    [
      'the graduation of a school, at either end',
      school({ start: '2015-08', end: '2019-05' }),
      school({ start: '2019', end: null }),
    ],
    ['a subject that the degree names', degree('BSc, Math', null), degree('BSc', 'math')],
    ['a degree without its subject', degree('BSc, Math', null), degree('BSc', null)],
    ['a subject with a stray comma', degree('BSc', 'Math'), degree('BSc', 'Math,')],
  ])('counts as carried %s', (_, held, double) => {
    expect(lost(held, double)).toEqual([]);
  });

  it.each<[string, FactPayload, FactPayload, string[][]]>([
    [
      'a month that the result gives only the year of',
      job({ period: { start: '2020', end: 'present' } }),
      job({ period: { start: '2020-03', end: 'present' } }),
      [['Dates', 'Mar 2020 to present']],
    ],
    [
      'an end that the result says goes on',
      job({ period: { start: '2020', end: 'present' } }),
      job({ period: { start: '2020', end: '2021' } }),
      [['Dates', '2020 to 2021']],
    ],
    [
      'a further subject',
      degree('BSc, Math', null),
      degree('BSc', 'Math, Physics'),
      [['Subject', 'Math, Physics']],
    ],
    ['another degree', degree('BSc', null), degree('MSc', null), [['Degree or course', 'MSc']]],
  ])('doesn’t count %s', (_, held, double, gone) => {
    expect(lost(held, double)).toEqual(gone);
  });
});
