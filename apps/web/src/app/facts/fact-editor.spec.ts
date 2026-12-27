import { TestBed } from '@angular/core/testing';
import type { FactPayload, Metric } from '@resumetailor/shared';
import { FactEditor } from './fact-editor';
import { blankResult, type ResultValues } from './result-values';

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;

const ID = '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01';
const change: Metric = {
  type: 'change',
  id: ID,
  direction: 'decrease',
  subject: 'page load time',
  by: 30,
  unit: '%',
  period: null,
};
const accomplishment = (parts: Partial<Accomplishment> = {}): Accomplishment => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Reduced page load time by 30% with a cache',
  use: 'free',
  action: 'reduced',
  object: 'page load time',
  method: 'with a cache',
  context: null,
  skills: ['Redis'],
  period: null,
  metrics: [change],
  ...parts,
});

async function edit(payload: FactPayload = accomplishment(), extra: ResultValues[] = []) {
  const fixture = TestBed.createComponent(FactEditor);
  fixture.componentRef.setInput('payload', payload);
  fixture.componentRef.setInput('extraResults', extra);
  const saved: FactPayload[] = [];
  fixture.componentInstance.save.subscribe((next) => saved.push(next));
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const root = fixture.nativeElement as HTMLElement;
  const all = <T extends Element = HTMLElement>(selector: string) =>
    Array.from(root.querySelectorAll<T>(selector));
  const field = (name: string, index = 0) => all<HTMLInputElement>(`[name="${name}"]`)[index]!;
  const type = async (name: string, value: string, index = 0) => {
    field(name, index).value = value;
    field(name, index).dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const choose = async (name: string, value: string, index = 0) => {
    const select = all<HTMLSelectElement>(`select[name="${name}"]`)[index]!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
    await settle();
  };
  const click = async (name: string, index = 0) => {
    all<HTMLButtonElement>(`[data-test="${name}"]`)[index]!.click();
    await settle();
  };
  const quoteOnly = async () => {
    field('quoteOnly').click();
    await settle();
  };
  const submit = async () => {
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    return saved.at(-1) as Accomplishment;
  };
  const texts = (selector: string) =>
    all(selector).map((element) => element.textContent!.replace(/\s+/g, ' ').trim());
  const wordings = () => texts('[data-test="wording"]');
  const uncovered = () => texts('[data-test="uncovered"]');
  const problem = () => texts('[role="alert"]')[0] ?? '';
  const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!;
  return {
    fixture,
    button,
    root,
    saved,
    field,
    type,
    choose,
    click,
    quoteOnly,
    submit,
    texts,
    wordings,
    uncovered,
    problem,
  };
}

describe('FactEditor, an accomplishment', () => {
  it('has a field for each part, with plain labels, and saves what was typed', async () => {
    const { root, type, submit } = await edit();
    const labels = Array.from(root.querySelectorAll('label'), (label) =>
      label.firstChild!.textContent!.trim(),
    );
    expect(labels).toEqual(
      expect.arrayContaining([
        'Original line',
        'What you did (verb)',
        'What it was',
        'How',
        'For whom or where',
      ]),
    );
    await type('action', ' cut ');
    await type('object', 'load times');
    await type('method', '');
    await type('context', 'the checkout team');
    await type('text', 'Cut load times by 30%');
    await type('skills', 'Redis\n\nHazard analysis (HAZOP, FMEA)');
    expect(await submit()).toEqual(
      accomplishment({
        text: 'Cut load times by 30%',
        action: 'cut',
        object: 'load times',
        method: null,
        context: 'the checkout team',
        skills: ['Redis', 'Hazard analysis (HAZOP, FMEA)'],
      }),
    );
  });

  it('asks for no parts of a line that is only quoted, and keeps what was typed', async () => {
    const { root, type, quoteOnly, submit, field, wordings, uncovered } = await edit(
      accomplishment({ text: 'Cut 40 builds', metrics: [change] }),
    );
    expect(uncovered()).toHaveLength(1);
    await type('action', 'cut');
    await quoteOnly();
    for (const name of ['action', 'object', 'method', 'context']) {
      expect(root.querySelector(`[name="${name}"]`), name).toBeNull();
    }
    // no wording of it will ever be used
    expect([wordings(), uncovered()]).toEqual([[], []]);
    expect(await submit()).toMatchObject({
      use: 'quote_only',
      action: 'cut',
      object: 'page load time',
      metrics: [change],
    });
    await quoteOnly();
    expect(field('action').value).toBe('cut');
    expect(await submit()).toMatchObject({ use: 'free' });
  });

  it('shows the wordings of each result as it is typed', async () => {
    const { type, wordings } = await edit();
    expect(wordings()).toContain('cut page load time by 30%');
    await type('by', '35.5');
    await type('period', 'in 6 months');
    expect(wordings()).toContain('cut page load time by 35.5% in 6 months');
    await type('by', 'thirty');
    expect(wordings()).toEqual([]);
  });

  it('keeps the id of a result on an edit and on a change of kind', async () => {
    const { choose, type, submit, wordings } = await edit();
    await choose('type', 'count');
    await type('lead', 'serving');
    await type('value', '1200');
    await type('what', 'users');
    // the unit is still there, and is now part of the count
    expect(wordings()).toEqual(['serving 1,200% users']);
    await type('unit', '');
    expect(wordings()).toEqual(['serving 1,200 users']);
    const count = {
      type: 'count',
      id: ID,
      lead: 'serving',
      value: 1200,
      atLeast: false,
      what: 'users',
    };
    expect((await submit()).metrics).toEqual([{ ...count, unit: null, period: null }]);
    await type('unit', 'USD');
    expect(wordings()).toEqual(['serving $1,200 users']);
    expect((await submit()).metrics).toEqual([{ ...count, unit: 'USD', period: null }]);
    await choose('type', 'from_to');
    await type('from', '40');
    await type('to', '0');
    await type('unit', 'min');
    expect((await submit()).metrics).toEqual([
      {
        type: 'from_to',
        id: ID,
        subject: 'page load time',
        from: 40,
        to: 0,
        unit: 'min',
        period: null,
      },
    ]);
  });

  it('marks a count as "or more", and keeps the mark', async () => {
    const count: Metric = {
      type: 'count',
      id: ID,
      lead: 'answering',
      value: 100,
      atLeast: true,
      unit: null,
      what: 'daily emails',
      period: null,
    };
    const { field, choose, submit, wordings } = await edit(accomplishment({ metrics: [count] }));
    expect(field('atLeast').checked).toBe(true);
    expect(wordings()).toEqual(['answering 100+ daily emails']);
    expect((await submit()).metrics).toEqual([count]);
    field('atLeast').click();
    expect((await submit()).metrics).toEqual([{ ...count, atLeast: false }]);
    expect(wordings()).toEqual(['answering 100 daily emails']);
    field('atLeast').click();
    await choose('type', 'from_to');
    expect(field('atLeast')).toBeUndefined();
    await choose('type', 'count');
    expect(field('atLeast').checked).toBe(true);
  });

  it('opens with the results that another form started, filled in as far as they are', async () => {
    const half = { ...blankResult(), type: 'count' as const, value: '40', what: 'builds' };
    const { field, submit, saved, problem, type } = await edit(accomplishment(), [half]);
    expect([field('value').value, field('what').value]).toEqual(['40', 'builds']);
    await submit();
    expect(saved).toEqual([]);
    expect(problem()).toContain('Result 2, “Words before the number”');
    await type('lead', 'ran');
    expect((await submit()).metrics).toEqual([
      change,
      {
        type: 'count',
        id: half.id,
        lead: 'ran',
        value: 40,
        atLeast: false,
        unit: null,
        what: 'builds',
        period: null,
      },
    ]);
  });

  it('saves nothing while it is blocked, and can still be discarded', async () => {
    const { root, submit, saved, fixture, button } = await edit();
    fixture.componentRef.setInput('blocked', true);
    await submit();
    expect(saved).toEqual([]);
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(button('discard').disabled).toBe(false);
  });

  it('adds a result with nothing filled in, not even the direction, and removes one', async () => {
    const { click, choose, type, submit, problem, saved, field } = await edit();
    await click('add-metric');
    await type('subject', 'sales', 1);
    await type('by', '5', 1);
    await submit();
    expect(saved).toEqual([]);
    expect(problem()).toContain('Result 2, “Direction”');
    await choose('direction', 'increase', 1);
    const metrics = (await submit()).metrics;
    expect(metrics).toEqual([
      change,
      expect.objectContaining({ direction: 'increase', subject: 'sales', by: 5, unit: null }),
    ]);
    expect(metrics[1]!.id).not.toBe(ID);
    await click('remove-metric');
    expect(field('subject').value).toBe('sales');
    expect((await submit()).metrics).toEqual([metrics[1]]);
  });

  it.each([
    ['', 'enter a number'],
    ['thirty', 'enter a number'],
    ['1e999', 'enter a number'],
    ['-3', 'must be'],
    ['0', 'must be above 0'],
  ])('saves no result with the amount "%s"', async (by, why) => {
    const { type, submit, saved, problem, field } = await edit();
    await type('by', by);
    await submit();
    expect(saved).toEqual([]);
    expect(problem()).toContain('Result 1, “By”');
    expect(problem()).toContain(why);
    expect(field('by').value).toBe(by);
  });

  it('notes each number of the line that no result holds, for a free line', async () => {
    const { type, click, uncovered } = await edit(
      accomplishment({ text: 'Cut 3 builds by 30% in 2021' }),
    );
    expect(uncovered()).toEqual([
      "“3”: This number can't be used until you add it as a result.",
      "“2021”: This number can't be used until you add it as a result.",
    ]);
    await type('text', 'Cut builds by 30%');
    expect(uncovered()).toEqual([]);
    await click('remove-metric');
    expect(uncovered()).toEqual(["“30%”: This number can't be used until you add it as a result."]);
  });

  it('shows HTML in what was typed as text', async () => {
    const markup = '<img src=x onerror=alert(1)>';
    const { root, field, wordings } = await edit(
      accomplishment({ text: markup, object: markup, metrics: [{ ...change, subject: markup }] }),
    );
    expect(root.querySelector('img')).toBeNull();
    expect(field('object').value).toBe(markup);
    expect(wordings()).toContain(`cut ${markup} by 30%`);
  });
});

describe('FactEditor, a project', () => {
  const project: FactPayload = {
    kind: 'project',
    schemaVersion: 1,
    name: 'Sample Tool',
    period: { start: '2022', end: null },
    url: null,
  };

  it('asks for its name, link and dates, and saves what was typed', async () => {
    const { texts, type, field, submit } = await edit(project);
    expect(texts('label')).toEqual([
      'Project name',
      'Link A web address that starts with https:// or http://',
      'From',
      'To',
    ]);
    expect([field('name').value, field('url').value, field('start').value]).toEqual([
      'Sample Tool',
      '',
      '2022',
    ]);
    await type('url', ' https://code.example.org/sample/tool ');
    await type('end', 'Present');
    expect(await submit()).toEqual({
      ...project,
      url: 'https://code.example.org/sample/tool',
      period: { start: '2022', end: 'present' },
    });
  });

  it('saves cleared fields as not stated, and shows a link as text only', async () => {
    const url = 'https://code.example.org/sample/tool';
    const { root, type, submit } = await edit({ ...project, url });
    expect(root.querySelector('a')).toBeNull();
    await type('url', '');
    await type('start', '');
    expect(await submit()).toEqual({ ...project, period: { start: null, end: null } });
  });
});
