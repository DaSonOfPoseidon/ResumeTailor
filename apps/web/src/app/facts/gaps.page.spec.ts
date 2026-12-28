import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type {
  FactPayload,
  FactResponse,
  FactSuggestion,
  GapItem,
  GapsResponse,
  Metric,
} from '@resumetailor/shared';
import { GapsPage } from './gaps.page';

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
  text: 'Cut page load time by 30% with Redis and cut build time by 18%',
  use: 'free',
  action: 'cut',
  object: 'page load time',
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
  ...parts,
});
const suggestion: FactSuggestion = {
  results: [change],
  drafts: [{ type: 'change', direction: null, subject: 'build time', by: 18, unit: '%' }],
  skills: [
    { name: 'Redis', sure: true },
    { name: 'caching', sure: false },
  ],
};
const item = (factId: string, parts: Partial<GapItem> = {}): GapItem => ({
  factId,
  basedOnRevisionId: `rev-${factId}`,
  containerId: 'job',
  payload: accomplishment(),
  gaps: ['results', 'skills'],
  suggestion: null,
  ...parts,
});

const factOf = (
  id: string,
  payload: FactPayload,
  containerId: string | null = 'job',
  status: 'approved' | 'pending' = 'approved',
): FactResponse => {
  const revision = {
    id: `rev-${id}`,
    number: 1,
    payload,
    source: { kind: 'manual' as const },
    status,
    note: null,
    createdAt: '2026-12-22T00:00:00Z',
  };
  return {
    id,
    kind: payload.kind,
    containerId,
    status: 'active',
    current: status === 'approved' ? revision : null,
    newest: revision,
    before: null,
  };
};
const skillClaim = (id: string, skill: string): FactResponse =>
  factOf(id, { kind: 'skill_claim', schemaVersion: 1, skill, detail: null }, null);

const containers = [{ id: 'job', kind: 'job' as const, name: 'Example Works' }];

const settings = (locality: 'local' | 'external', fallback?: 'local' | 'external') => ({
  tasks: [
    {
      taskName: 'find_details',
      modelConfigId: 'm1',
      fallbackModelConfigIds: fallback ? ['m2'] : [],
    },
  ],
  models: [
    { id: 'm1', providerId: locality, providerName: locality, label: 'Small', status: 'active' },
    ...(fallback
      ? [{ id: 'm2', providerId: fallback, providerName: fallback, label: 'B', status: 'active' }]
      : []),
  ],
  providers: [
    { id: 'local', locality: 'local' },
    { id: 'external', locality: 'external' },
  ],
});

type Options = {
  items?: GapItem[];
  run?: GapsResponse['run'];
  facts?: FactResponse[];
  models?: ReturnType<typeof settings>;
  // the first load of the record fails
  broken?: boolean;
};

async function open({ items = [item('a')], run = null, facts, models, broken }: Options = {}) {
  vi.useFakeTimers();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(GapsPage);
  document.body.append(fixture.nativeElement as HTMLElement);
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  await settle();
  const record = facts ?? items.map((i) => factOf(i.factId, i.payload, i.containerId));
  const answerRecord = async (list = record) => {
    http.expectOne('/api/facts').flush({ containers, facts: list });
    await settle();
  };
  const answerGaps = async (response: Partial<GapsResponse> = {}) => {
    http.expectOne('/api/facts/gaps').flush({ run, items, ...response });
    await settle();
  };
  const answerModels = async () => {
    const given = models ?? settings('local');
    for (const part of ['tasks', 'models', 'providers'] as const) {
      http.match(`/api/settings/${part}`).forEach((req) => req.flush(given[part]));
    }
    await settle();
  };
  if (broken) {
    http.expectOne('/api/facts').flush(null, { status: 500, statusText: 'No' });
  } else {
    await answerRecord();
  }
  await answerGaps();
  await answerModels();
  const root = fixture.nativeElement as HTMLElement;
  const all = <T extends Element = HTMLElement>(selector: string) =>
    Array.from(root.querySelectorAll<T>(selector));
  const text = (selector: string) =>
    all(selector)
      .map((element) => element.textContent!.replace(/\s+/g, ' ').trim())
      .join(' | ');
  const button = (name: string, index = 0) =>
    all<HTMLButtonElement>(`[data-test="${name}"]`)[index]!;
  const click = async (name: string, index = 0) => {
    button(name, index).click();
    await settle();
  };
  // the box whose label says this
  const box = (label: string) =>
    all<HTMLLabelElement>('label')
      .find((found) => found.textContent!.replace(/\s+/g, ' ').trim() === label)!
      .querySelector<HTMLInputElement>('input')!;
  const boxes = () =>
    all<HTMLInputElement>('input[type="checkbox"]').map((input) => [
      input.closest('label')!.textContent!.replace(/\s+/g, ' ').trim(),
      input.checked,
    ]);
  const tick = async (label: string) => {
    box(label).click();
    await settle();
  };
  const field = (name: string) => root.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const type = async (name: string, value: string) => {
    field(name).value = value;
    field(name).dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const choose = async (name: string, value: string) => {
    const select = root.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
    await settle();
  };
  const fill = (factId = 'a') =>
    http.expectOne({ method: 'POST', url: `/api/facts/${factId}/fill` });
  // the record is loaded again after a save, for the skills of the next item
  const saved = async (factId = 'a') => {
    fill(factId).flush({ revisionId: 'r2' });
    await settle();
    await answerRecord();
  };
  const heading = () => text('h2');
  const problem = () => text('[role="alert"]');
  return {
    http,
    fixture,
    root,
    settle,
    answerRecord,
    answerGaps,
    answerModels,
    all,
    text,
    button,
    click,
    box,
    boxes,
    tick,
    field,
    type,
    choose,
    fill,
    saved,
    heading,
    problem,
  };
}

describe('GapsPage', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('shows one fact at a time, with where it belongs and what it says', async () => {
    const { heading, text, click } = await open({ items: [item('a'), item('b'), item('c')] });
    expect(heading()).toBe('Item 1 of 3: Example Works');
    expect(text('[data-test="fact-text"]')).toContain('Cut page load time by 30% with Redis');
    expect(text('[data-test="fact-text"]')).toContain('What you did: cut');
    await click('skip');
    expect(heading()).toBe('Item 2 of 3: Example Works');
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('names the job by its title too', async () => {
    const head = factOf('h', {
      kind: 'employment',
      schemaVersion: 1,
      employer: 'Example Works',
      title: 'Designer',
      location: null,
      period: { start: '2021', end: 'present' },
    });
    const { heading } = await open({
      items: [item('a')],
      facts: [head, factOf('a', accomplishment())],
    });
    expect(heading()).toBe('Item 1 of 1: Designer at Example Works');
  });

  it('says when nothing is missing', async () => {
    const { text, root } = await open({ items: [] });
    expect(text('[data-test="none"]')).toBe('Nothing is missing that the app asks for.');
    expect(root.querySelector('a[href="/facts"]')).not.toBeNull();
    expect(root.querySelector('form')).toBeNull();
  });

  it('offers to load again when the record can’t be loaded', async () => {
    const page = await open({ broken: true });
    expect(page.problem()).toContain('HTTP 500');
    await page.click('load-again');
    await page.answerRecord();
    await page.answerGaps();
    await page.answerModels();
    expect(page.problem()).toBe('');
    expect(page.heading()).toBe('Item 1 of 1: Example Works');
  });

  it('ticks what code could place and known skills, and offers the rest unticked', async () => {
    const { boxes, text } = await open({ items: [item('a', { suggestion })] });
    expect(boxes()).toEqual([
      ['reduced page load time by 30%', true],
      ['Please check: 18%', false],
      ['Redis', true],
      ['caching', false],
    ]);
    expect(text('form')).toContain('Found in your words');
    expect(text('form')).toContain('Only you know');
  });

  it('offers the record’s other skills, those of the same job first, at most 12', async () => {
    const own = factOf('o', accomplishment({ skills: ['Kubernetes', 'redis'] }), 'job');
    const claims = Array.from({ length: 14 }, (_, i) => skillClaim(`s${i}`, `Skill ${i}`));
    const { boxes } = await open({
      items: [item('a', { suggestion })],
      facts: [...claims, own, factOf('a', accomplishment())],
    });
    // Redis is already offered as found in the words
    expect(
      boxes()
        .slice(4)
        .map(([label]) => label),
    ).toEqual(['Kubernetes', ...Array.from({ length: 11 }, (_, i) => `Skill ${i}`)]);
    expect(
      boxes()
        .slice(4)
        .some(([, ticked]) => ticked),
    ).toBe(false);
  });

  it('saves only what was ticked and typed, with new ids for the results', async () => {
    const payload = accomplishment({ object: null, metrics: [] });
    const { tick, type, choose, click, fill, button, settle, answerRecord, heading } = await open({
      items: [item('a', { payload, gaps: ['parts', 'results', 'skills'], suggestion }), item('b')],
      facts: [factOf('a', payload), factOf('b', accomplishment()), skillClaim('s', 'Kubernetes')],
    });
    await type('object', ' load time ');
    await tick('Please check: 18%');
    await choose('direction', 'decrease');
    await tick('Kubernetes');
    await type('other', 'Grafana, , nginx,Redis');
    expect(button('save').disabled).toBe(false);
    await click('save');
    // a second click while it is saved sends nothing
    await click('save');
    const sent = fill();
    const body = sent.request.body as { payload: Accomplishment };
    const [placed, checked] = body.payload.metrics;
    expect(sent.request.body).toEqual({
      basedOnRevisionId: 'rev-a',
      dismiss: [],
      payload: {
        ...payload,
        object: 'load time',
        skills: ['Redis', 'Kubernetes', 'Grafana', 'nginx'],
        metrics: [
          { ...change, id: placed!.id },
          {
            type: 'change',
            id: checked!.id,
            direction: 'decrease',
            subject: 'build time',
            by: 18,
            unit: '%',
            period: null,
          },
        ],
      },
    });
    expect([placed!.id, checked!.id]).not.toContain(ID);
    sent.flush({ revisionId: 'r2' });
    await settle();
    await answerRecord();
    expect(heading()).toBe('Item 2 of 2: Example Works');
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('holds the save back until something is chosen, and while a ticked draft is incomplete', async () => {
    const { button, tick, choose, text, root, type } = await open({
      items: [item('a', { suggestion: { ...suggestion, results: [], skills: [] } })],
    });
    expect(button('save').disabled).toBe(true);
    await type('other', '  ,  ');
    expect(button('save').disabled).toBe(true);
    await tick('Please check: 18%');
    expect(button('save').disabled).toBe(true);
    expect(text('[data-test="draft-problem"]')).toBe(
      'Please check: 18%, “Direction”: choose “went up” or “went down”. Fix it, or untick it.',
    );
    expect(text('[data-test="wording"]')).toBe('');
    await choose('direction', 'decrease');
    expect(text('[data-test="wording"]')).toContain('cut build time by 18%');
    expect(root.querySelector('[data-test="draft-problem"]')).toBeNull();
    expect(button('save').disabled).toBe(false);
    await type('subject', '');
    expect(text('[data-test="draft-problem"]')).toContain('“What was measured”: must not be empty');
    expect(button('save').disabled).toBe(true);
    await tick('Please check: 18%');
    expect(button('save').disabled).toBe(true);
  });

  it('asks for what is missing with the fields of the fact’s kind', async () => {
    const payload: FactPayload = {
      kind: 'employment',
      schemaVersion: 1,
      employer: null,
      title: 'Designer',
      location: 'Springfield',
      period: { start: null, end: '2025' },
    };
    const { type, click, fill, settle, answerRecord, all, text } = await open({
      items: [item('a', { payload, gaps: ['employer', 'dates'] })],
    });
    expect(all('input').map((input) => input.getAttribute('name'))).toEqual(['employer', 'start']);
    await type('employer', 'Example Works');
    await type('start', '2021-03');
    await click('save');
    const sent = fill();
    expect((sent.request.body as { payload: FactPayload }).payload).toEqual({
      ...payload,
      employer: 'Example Works',
      period: { start: '2021-03', end: '2025' },
    });
    sent.flush({ revisionId: 'r2' });
    await settle();
    await answerRecord();
    expect(text('[data-test="filled"]')).toBe('You filled 1 of 1.');
  });

  it('takes only a web address as a link, and keeps "present" for what goes on', async () => {
    const payload: FactPayload = {
      kind: 'project',
      schemaVersion: 1,
      name: 'Side project',
      period: { start: null, end: null },
      url: null,
    };
    const { type, button, text, click, fill, settle, answerRecord } = await open({
      items: [item('a', { payload, gaps: ['dates', 'link'] })],
    });
    await type('url', 'example.org');
    expect(text('form')).toContain('a web address that starts with');
    expect(button('save').disabled).toBe(true);
    await type('url', 'https://example.org');
    await type('end', 'Present');
    await click('save');
    const sent = fill();
    expect((sent.request.body as { payload: FactPayload }).payload).toEqual({
      ...payload,
      url: 'https://example.org',
      period: { start: null, end: 'present' },
    });
    sent.flush({ revisionId: 'r2' });
    await settle();
    await answerRecord();
  });

  it('says that saving approves a fact that still waits', async () => {
    const { text } = await open({ facts: [factOf('a', accomplishment(), 'job', 'pending')] });
    expect(text('form')).toContain('This fact still waits for your approval. Saving approves it.');
  });

  it('keeps what was typed when a save is refused', async () => {
    const { tick, type, click, fill, settle, problem, field, box, button, heading } = await open({
      items: [item('a', { suggestion }), item('b')],
    });
    await tick('caching');
    await type('other', 'Grafana');
    await click('save');
    fill().flush(
      { message: 'To approve this, fill in “What it was”.' },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await settle();
    expect(problem()).toContain('fill in “What it was”');
    expect([field('other').value, box('caching').checked]).toEqual(['Grafana', true]);
    expect(button('save').disabled).toBe(false);
    expect(heading()).toBe('Item 1 of 2: Example Works');
  });

  it('loads a fact that was changed elsewhere again, and keeps what was ticked and typed', async () => {
    const page = await open({ items: [item('a', { suggestion })] });
    await page.tick('caching');
    await page.type('other', 'Grafana');
    await page.click('save');
    page
      .fill()
      .flush(
        { message: 'This fact was changed since you opened it' },
        { status: 409, statusText: 'Conflict' },
      );
    await page.settle();
    // the change holds one of the ticked results already
    const newer = accomplishment({
      object: 'load time',
      metrics: [{ ...change, id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a02' }],
    });
    await page.answerRecord([factOf('a', newer)]);
    await page.answerGaps({
      items: [item('a', { basedOnRevisionId: 'rev-new', payload: newer, gaps: ['skills'] })],
    });
    // the new version wasn't read, so reading is offered
    await page.answerModels();
    expect(page.problem()).toContain('This fact was changed since you opened it');
    expect(page.problem()).toContain('what you typed is kept');
    expect(page.text('[data-test="fact-text"]')).toContain('What it was: load time');
    expect([page.field('other').value, page.box('caching').checked]).toEqual(['Grafana', true]);
    expect(page.boxes().map(([label]) => label)).not.toContain('reduced page load time by 30%');
    await page.click('save');
    const sent = page.fill();
    expect(sent.request.body).toEqual({
      basedOnRevisionId: 'rev-new',
      dismiss: [],
      payload: { ...newer, skills: ['Redis', 'caching', 'Grafana'] },
    });
    sent.flush({ revisionId: 'r2' });
    await page.settle();
    await page.answerRecord();
  });

  const conflict = async (
    page: Awaited<ReturnType<typeof open>>,
    newer: Accomplishment,
    gaps: GapItem['gaps'] = ['results', 'skills'],
  ) => {
    page
      .fill()
      .flush(
        { message: 'This fact was changed since you opened it' },
        { status: 409, statusText: 'Conflict' },
      );
    await page.settle();
    await page.answerRecord([factOf('a', newer)]);
    await page.answerGaps({
      items: [item('a', { basedOnRevisionId: 'rev-new', payload: newer, gaps })],
    });
    await page.answerModels();
  };

  it('saves nothing that was read from a line that was changed elsewhere', async () => {
    const page = await open({ items: [item('a', { suggestion })] });
    await page.tick('Please check: 18%');
    await page.choose('direction', 'decrease');
    await page.tick('caching');
    await page.type('other', 'Grafana');
    await page.click('save');
    const newer = accomplishment({ text: 'Cut page load time with a cache' });
    await conflict(page, newer);
    expect(page.problem()).toContain('The line itself was changed');
    expect(page.boxes()).toEqual([['Please check: 18%', false]]);
    await page.click('save');
    const sent = page.fill();
    expect((sent.request.body as { payload: Accomplishment }).payload).toEqual({
      ...newer,
      skills: ['Grafana'],
    });
    sent.flush({ revisionId: 'r2' });
    await page.settle();
    await page.answerRecord();
  });

  it('keeps what was typed into a draft of a line that was changed elsewhere', async () => {
    const page = await open({ items: [item('a', { suggestion })] });
    await page.tick('Please check: 18%');
    await page.type('subject', 'compile time');
    await page.choose('direction', 'decrease');
    await page.click('save');
    await conflict(page, accomplishment({ text: 'Cut compile time by 18%' }));
    await page.tick('Please check: 18%');
    expect(page.field('subject').value).toBe('compile time');
  });

  it('offers no draft again that the fact holds by now', async () => {
    const page = await open({ items: [item('a', { suggestion })] });
    await page.tick('Please check: 18%');
    await page.choose('direction', 'decrease');
    await page.click('save');
    const held: Metric = {
      ...change,
      id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a03',
      subject: 'build time',
      by: 18,
    };
    await conflict(page, accomplishment({ metrics: [held] }));
    expect(page.boxes().map(([label]) => label)).toEqual([
      'reduced page load time by 30%',
      'Redis',
      'caching',
    ]);
  });

  const heldBuild: Metric = {
    ...change,
    id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a04',
    subject: 'the time of builds',
    by: 18,
  };
  const heldLoad: Metric = {
    ...change,
    id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a05',
    subject: 'the time to load',
  };

  it('ticks nothing that the change may hold in other words', async () => {
    const page = await open({ items: [item('a', { suggestion })] });
    await page.tick('Please check: 18%');
    await page.click('save');
    // held back, as the draft is incomplete
    page.http.expectNone('/api/facts/a/fill');
    await page.type('subject', 'build time');
    await page.choose('direction', 'increase');
    await page.click('save');
    await conflict(page, accomplishment({ metrics: [heldBuild, heldLoad] }));
    expect(page.boxes().slice(0, 2)).toEqual([
      ['reduced page load time by 30%', false],
      ['Please check: 18%', false],
    ]);
  });

  it('still offers a draft, unticked, beside an amount that the change holds', async () => {
    const page = await open({ items: [item('a', { suggestion })] });
    await page.click('save');
    await conflict(page, accomplishment({ metrics: [heldBuild] }));
    expect(page.boxes().slice(0, 2)).toEqual([
      ['reduced page load time by 30%', true],
      ['Please check: 18%', false],
    ]);
  });

  it('keeps what was typed into a draft that was unticked, of a line that was changed', async () => {
    const page = await open({ items: [item('a', { suggestion })] });
    await page.tick('Please check: 18%');
    await page.type('subject', 'compile time');
    await page.tick('Please check: 18%');
    await page.click('save');
    await conflict(page, accomplishment({ text: 'Cut compile time by 18%' }));
    await page.tick('Please check: 18%');
    expect(page.field('subject').value).toBe('compile time');
  });

  it('keeps the skills that were typed, also when the change added skills', async () => {
    const page = await open({
      items: [item('a', { suggestion })],
      facts: [factOf('a', accomplishment()), skillClaim('s', 'Kubernetes')],
    });
    await page.tick('Kubernetes');
    await page.type('other', 'Grafana');
    await page.click('save');
    const newer = accomplishment({ skills: ['Redis'] });
    await conflict(page, newer, ['results']);
    expect(page.problem()).toContain('what you typed is kept');
    expect([page.field('other').value, page.box('Kubernetes').checked]).toEqual(['Grafana', true]);
    await page.click('save');
    const sent = page.fill();
    expect((sent.request.body as { payload: Accomplishment }).payload.skills).toEqual([
      'Redis',
      'Kubernetes',
      'Grafana',
    ]);
    sent.flush({ revisionId: 'r2' });
    await page.settle();
    await page.answerRecord();
  });

  it('says which typed values are left out, as the change filled them', async () => {
    const payload: FactPayload = {
      kind: 'employment',
      schemaVersion: 1,
      employer: null,
      title: null,
      location: null,
      period: { start: '2020', end: null },
    };
    const page = await open({ items: [item('a', { payload, gaps: ['employer', 'title'] })] });
    await page.type('employer', 'Example Works');
    await page.type('title', 'Designer');
    await page.click('save');
    const newer: FactPayload = { ...payload, employer: 'Sample Labs' };
    page
      .fill()
      .flush(
        { message: 'This fact was changed since you opened it' },
        { status: 409, statusText: 'Conflict' },
      );
    await page.settle();
    await page.answerRecord([factOf('a', newer)]);
    await page.answerGaps({
      items: [item('a', { basedOnRevisionId: 'rev-new', payload: newer, gaps: ['title'] })],
    });
    expect(page.problem()).toContain('What you typed under “Employer” is left out');
    await page.click('save');
    const sent = page.fill();
    expect((sent.request.body as { payload: FactPayload }).payload).toEqual({
      ...newer,
      title: 'Designer',
    });
    sent.flush({ revisionId: 'r2' });
    await page.settle();
    await page.answerRecord();
  });

  it('keeps the skills that the fact has as they are', async () => {
    const payload = accomplishment({ skills: ['Go', 'go'] });
    const page = await open({ items: [item('a', { payload, gaps: ['skills'] })] });
    await page.type('other', 'GO, Rust, rust');
    await page.click('save');
    const sent = page.fill();
    expect((sent.request.body as { payload: Accomplishment }).payload.skills).toEqual([
      'Go',
      'go',
      'Rust',
    ]);
    sent.flush({ revisionId: 'r2' });
    await page.settle();
    await page.answerRecord();
  });

  it('saves a whole fact from before a change over it no more, and keeps it to be read', async () => {
    const page = await open({ items: [item('a', { suggestion }), item('b')] });
    await page.click('edit');
    await page.type('object', 'load times');
    const submit = async () => {
      page.root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await page.settle();
    };
    await submit();
    await conflict(page, accomplishment({ context: 'the checkout team' }));
    expect(page.text('app-fact-editor [role="alert"]')).toContain('discard this form');
    expect(page.field('object').value).toBe('load times');
    expect(page.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
      true,
    );
    // nothing is sent: the form holds the fact as it was
    await submit();
    await page.click('discard');
    expect(page.problem()).toContain('It is shown as it is now, and what you typed is kept.');
    await page.click('edit');
    expect(page.field('context').value).toBe('the checkout team');
    await submit();
    const sent = page.fill();
    expect(sent.request.body).toMatchObject({
      basedOnRevisionId: 'rev-new',
      payload: { context: 'the checkout team' },
    });
    sent.flush({ revisionId: 'r2' });
    await page.settle();
    await page.answerRecord();
  });

  it('says when a changed fact lacks nothing any more, and lets the user go on', async () => {
    const page = await open({ items: [item('a', { suggestion }), item('b')] });
    await page.click('save');
    page.fill().flush({ message: 'This fact is retired' }, { status: 409, statusText: 'Conflict' });
    await page.settle();
    await page.answerRecord();
    await page.answerGaps({ items: [item('b')] });
    expect(page.problem()).toContain('This fact is retired');
    expect(page.problem()).toContain('Skip');
    expect(page.button('save').disabled).toBe(true);
    expect(page.button('edit').disabled).toBe(true);
    await page.click('skip');
    expect(page.heading()).toBe('Item 2 of 2: Example Works');
    expect(page.problem()).toBe('');
  });

  it('leads from the whole form of a fact that is gone back to Skip', async () => {
    const page = await open({ items: [item('a'), item('b')] });
    await page.click('edit');
    page.root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await page.settle();
    page.fill().flush({ message: 'This fact is retired' }, { status: 409, statusText: 'Conflict' });
    await page.settle();
    await page.answerRecord();
    await page.answerGaps({ items: [item('b')] });
    expect(page.problem()).toContain('discard this form, then go on with Skip');
    expect(page.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
      true,
    );
    await page.click('discard');
    expect(page.problem()).toContain('it was retired: go on with Skip');
    expect(page.button('add-result').disabled).toBe(true);
    await page.click('skip');
    expect(page.heading()).toBe('Item 2 of 2: Example Works');
  });

  it('dismisses the gaps that are shown, after asking once', async () => {
    const { click, http, settle, heading } = await open({ items: [item('a'), item('b')] });
    await click('retire');
    await click('confirm');
    const sent = http.expectOne({ method: 'POST', url: '/api/facts/a/gaps/dismiss' });
    expect(sent.request.body).toEqual({ gaps: ['results', 'skills'] });
    sent.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    expect(heading()).toBe('Item 2 of 2: Example Works');
  });

  it('stays on an item whose dismissal failed', async () => {
    const { click, http, settle, heading, problem } = await open({
      items: [item('a'), item('b')],
    });
    await click('retire');
    await click('confirm');
    http.expectOne('/api/facts/a/gaps/dismiss').flush(null, { status: 500, statusText: 'No' });
    await settle();
    expect(problem()).toContain('HTTP 500');
    expect(heading()).toBe('Item 1 of 2: Example Works');
  });

  it('says after the last item how many were filled, and leads back', async () => {
    const { click, saved, heading, text, root } = await open({
      items: [item('a', { suggestion }), item('b')],
    });
    await click('save');
    await saved();
    await click('skip');
    expect(heading()).toBe('That was the last one');
    expect(document.activeElement?.tagName).toBe('H2');
    expect(text('[data-test="filled"]')).toBe('You filled 1 of 2.');
    expect(root.querySelector('form')).toBeNull();
    expect(root.querySelector('a[href="/facts"]')).not.toBeNull();
  });

  it('takes the second click of a double click for no click on the next item', async () => {
    const { button, settle, saved, click, heading } = await open({
      items: [item('a', { suggestion }), item('b', { suggestion })],
    });
    await click('save');
    await saved();
    for (const name of ['save', 'skip']) {
      button(name).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      await settle();
    }
    expect(heading()).toBe('Item 2 of 2: Example Works');
  });

  it('opens the whole fact with what was chosen and a result to fill in', async () => {
    const page = await open({ items: [item('a', { suggestion }), item('b')] });
    await page.tick('Please check: 18%');
    await page.type('other', 'Grafana');
    await page.click('add-result');
    const fields = (name: string) =>
      page.all<HTMLInputElement>(`[name="${name}"]`).map((input) => input.value);
    expect(fields('by')).toEqual(['30', '18', '']);
    expect(page.field('skills').value).toBe('Redis\nGrafana');
    expect(document.activeElement).toBe(page.all('select[name="type"]')[2]);
    await page.click('discard');
    // nothing of the answers is lost
    expect([page.field('other').value, page.box('Please check: 18%').checked]).toEqual([
      'Grafana',
      true,
    ]);
    await page.click('edit');
    expect(fields('by')).toEqual(['30', '18']);
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    await page.choose('direction', 'decrease');
    const directions = page.all<HTMLSelectElement>('select[name="direction"]');
    directions[1]!.value = 'decrease';
    directions[1]!.dispatchEvent(new Event('change'));
    await page.settle();
    page.root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await page.settle();
    const sent = page.fill();
    const { payload, dismiss } = sent.request.body as {
      payload: Accomplishment;
      dismiss: string[];
    };
    expect([payload.metrics.map((m) => (m.type === 'change' ? m.by : 0)), dismiss]).toEqual([
      [30, 18],
      [],
    ]);
    sent.flush(
      { message: 'This fact was changed since you opened it' },
      { status: 409, statusText: 'Conflict' },
    );
    await page.settle();
    await page.answerRecord();
    await page.answerGaps();
    // the form stays open with what was typed
    expect(fields('by')).toEqual(['30', '18']);
    expect(page.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
      true,
    );
    expect(page.text('app-fact-editor [role="alert"]')).toContain('changed since you opened it');
  });

  describe('the reading of the lines', () => {
    const found = [item('a', { suggestion }), item('b', { suggestion })];
    const answerRun = async (
      page: Awaited<ReturnType<typeof open>>,
      status: string,
      error: string | null = null,
    ) => {
      page.http.expectOne('/api/runs/run-1').flush({
        id: 'run-1',
        status,
        awaiting: null,
        steps: [{ name: 'find_details', status, error }],
      });
      await page.settle();
    };

    it('is started once, followed, and can be cancelled', async () => {
      const page = await open();
      expect(page.button('find').textContent!.trim()).toBe('Read my lines for details');
      await page.click('find');
      await page.click('find');
      page.http
        .expectOne({ method: 'POST', url: '/api/facts/gaps/find' })
        .flush({ runId: 'run-1' });
      await page.settle();
      expect(document.activeElement?.getAttribute('data-test')).toBe('reading');
      await answerRun(page, 'running');
      // the item on screen is one that it reads
      await page.answerGaps();
      expect(page.text('app-run-status')).toContain('Working on it');
      expect(page.root.querySelector('[data-test="find"]')).toBeNull();
      await page.click('cancel');
      page.http.expectOne('/api/runs/run-1/cancel').flush(null);
      await page.settle();
      await answerRun(page, 'cancelled');
      await page.answerGaps({ run: { id: 'run-1', status: 'cancelled' } });
      await page.answerModels();
      expect(page.button('find').textContent!.trim()).toBe('Read again');
    });

    it('shows its suggestions on an item that wasn’t touched, as they come', async () => {
      const page = await open({ run: { id: 'run-1', status: 'running' } });
      await answerRun(page, 'running');
      await page.answerGaps();
      expect(page.boxes()).toEqual([]);
      await page.settle(1_500);
      await answerRun(page, 'running');
      await page.answerGaps({ items: [item('a', { suggestion })] });
      expect(page.boxes()[0]).toEqual(['reduced page load time by 30%', true]);
      // the item has its suggestion, so it isn't asked for again
      await page.settle(1_500);
      await answerRun(page, 'running');
      await page.click('skip');
    });

    it('changes no ticks of an item that the user touched', async () => {
      const page = await open({
        items: [item('a'), item('b')],
        run: { id: 'run-1', status: 'running' },
      });
      await answerRun(page, 'running');
      await page.answerGaps();
      await page.type('other', 'Grafana');
      await page.settle(1_500);
      await answerRun(page, 'succeeded');
      await page.answerGaps({ run: { id: 'run-1', status: 'succeeded' }, items: found });
      expect([page.boxes(), page.field('other').value]).toEqual([[], 'Grafana']);
      await page.click('skip');
      expect(page.boxes()[0]).toEqual(['reduced page load time by 30%', true]);
    });

    it('changes nothing of an item while the user is asked about it', async () => {
      const page = await open({ run: { id: 'run-1', status: 'running' } });
      await answerRun(page, 'running');
      await page.answerGaps();
      await page.click('retire');
      await page.settle(1_500);
      await answerRun(page, 'succeeded');
      await page.answerGaps({ items: [item('a', { suggestion })] });
      expect(page.boxes()).toEqual([]);
    });

    it('takes a new reading for running also when the ended one answers late', async () => {
      const page = await open({ run: { id: 'run-0', status: 'failed' } });
      page.http.expectOne('/api/runs/run-0').flush({ id: 'run-0', status: 'failed', steps: [] });
      await page.settle();
      await page.click('find');
      page.http.expectOne('/api/facts/gaps/find').flush({ runId: 'run-1' });
      await page.settle();
      // what the ended one led to
      await page.answerGaps({ run: { id: 'run-0', status: 'failed' } });
      expect(page.root.querySelector('[data-test="find"]')).toBeNull();
      await answerRun(page, 'running');
      await page.answerGaps();
    });

    it('offers to read again only while lines are unread', async () => {
      const unread = await open({ run: { id: 'run-1', status: 'succeeded' } });
      expect(unread.button('find').textContent!.trim()).toBe('Read again');
      TestBed.resetTestingModule();
      const read = await open({
        items: [item('a', { suggestion })],
        run: { id: 'run-1', status: 'succeeded' },
      });
      expect(read.root.querySelector('[data-test="find"]')).toBeNull();
    });

    it('says why it failed', async () => {
      const page = await open({ run: { id: 'run-1', status: 'failed' } });
      await answerRun(page, 'failed', 'The model gave no usable answer.');
      await page.answerGaps({ run: { id: 'run-1', status: 'failed' } });
      expect(page.text('app-run-status')).toContain('The model gave no usable answer.');
      expect(page.button('find').textContent!.trim()).toBe('Read again');
    });

    it('follows one that was started elsewhere', async () => {
      const page = await open();
      await page.click('find');
      page.http
        .expectOne('/api/facts/gaps/find')
        .flush(
          { message: 'Your lines are already being read' },
          { status: 409, statusText: 'Conflict' },
        );
      await page.settle();
      await page.answerGaps({ run: { id: 'run-1', status: 'running' } });
      await answerRun(page, 'running');
      await page.answerGaps();
      expect(page.text('app-run-status')).toContain('Working on it');
      expect(page.problem()).toBe('');
    });

    it('follows one that was started elsewhere, also over a failed one', async () => {
      const page = await open({ run: { id: 'run-0', status: 'failed' } });
      page.http.expectOne('/api/runs/run-0').flush({ id: 'run-0', status: 'failed', steps: [] });
      await page.settle();
      await page.answerGaps({ run: { id: 'run-0', status: 'failed' } });
      await page.click('find');
      page.http
        .expectOne('/api/facts/gaps/find')
        .flush(
          { message: 'Your lines are already being read' },
          { status: 409, statusText: 'Conflict' },
        );
      await page.settle();
      await page.answerGaps({ run: { id: 'run-1', status: 'running' } });
      await answerRun(page, 'running');
      await page.answerGaps();
      expect(page.text('app-run-status')).toContain('Working on it');
      expect(page.root.querySelector('[data-test="find"]')).toBeNull();
    });

    it('takes no suggestion for a text that it doesn’t show', async () => {
      const page = await open({ run: { id: 'run-1', status: 'running' } });
      await answerRun(page, 'running');
      // the pending version was rejected elsewhere, and the one in use was read
      const older = accomplishment({ text: 'Cut load time' });
      await page.answerGaps({ items: [item('a', { payload: older, suggestion })] });
      expect(page.boxes()).toEqual([]);
    });

    it.each([
      ['no model', { tasks: [], models: [], providers: [] }],
      ['an outside model', settings('external')],
      ['an outside fallback', settings('local', 'external')],
    ])('is not offered with %s', async (_, models) => {
      const page = await open({ models: models as ReturnType<typeof settings> });
      expect(page.text('app-model-note')).toContain('a model on your network');
      expect(page.root.querySelector('a[href="/settings/tasks"]')).not.toBeNull();
      expect(page.button('find').disabled).toBe(true);
    });
  });
});
