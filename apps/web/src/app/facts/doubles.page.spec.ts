import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { DoubleFact, DoublesResponse, FactPayload, FactResponse } from '@resumetailor/shared';
import { DoublesPage } from './doubles.page';

const job = (location: string | null, start = '2020-03'): FactPayload => ({
  kind: 'employment',
  schemaVersion: 1,
  title: 'Dispatcher',
  employer: 'Northwind',
  location,
  period: { start, end: 'present' },
});
const school = (field: string | null): FactPayload => ({
  kind: 'education',
  schemaVersion: 1,
  institution: 'Example University',
  credential: 'Bachelor of Science',
  field,
  period: { start: null, end: '2019' },
});
const skill = (name: string): FactPayload => ({
  kind: 'skill_claim',
  schemaVersion: 1,
  skill: name,
  detail: null,
});
const line = (text: string): FactPayload => ({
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
});
const double = (
  factId: string,
  payload: FactPayload,
  parts: Partial<DoubleFact> = {},
): DoubleFact => ({
  factId,
  basedOnRevisionId: `rev-${factId}`,
  shownRevisionId: `shown-${factId}`,
  containerId: 'job',
  payload,
  inUse: true,
  ...parts,
});

const jobs = {
  keep: double('a', job(null)),
  others: [double('b', job('Springfield', '2020'))],
  merged: job('Springfield'),
};
const schools = {
  keep: double('c', school('Math')),
  others: [double('d', school('Math, Physics'))],
  merged: school('Math'),
};
const skills = {
  keep: double('e', skill('Angular'), { containerId: null }),
  others: [double('f', skill('AngularJS'), { containerId: null })],
  merged: skill('Angular'),
};
const pair = (first: string, second: string) => ({
  first: double(first, line(`Line ${first}`)),
  second: double(second, line(`Line ${second}`), { inUse: false }),
});

const nothing: DoublesResponse = { run: null, merges: [], lines: [], toCompare: 0 };

const settings = (locality: 'local' | 'external') => ({
  tasks: [{ taskName: 'find_doubles', modelConfigId: 'm1', fallbackModelConfigIds: [] }],
  models: [
    { id: 'm1', providerId: locality, providerName: locality, label: 'Small', status: 'active' },
  ],
  providers: [
    { id: 'local', locality: 'local' },
    { id: 'external', locality: 'external' },
  ],
});

const record = (facts: FactResponse[] = []) => ({
  containers: [{ id: 'job', kind: 'job', name: 'Example Works' }],
  facts,
});

type Options = {
  given?: Partial<DoublesResponse>;
  facts?: FactResponse[];
  // the first load fails
  broken?: boolean;
  locality?: 'local' | 'external';
};

async function open({ given = {}, facts, broken, locality = 'local' }: Options = {}) {
  vi.useFakeTimers();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(DoublesPage);
  document.body.append(fixture.nativeElement as HTMLElement);
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  await settle();
  const answerModels = async () => {
    const answer = settings(locality);
    for (const part of ['tasks', 'models', 'providers'] as const) {
      http.match(`/api/settings/${part}`).forEach((req) => req.flush(answer[part]));
    }
    await settle();
  };
  // one read of the page: the record and the doubles
  const answer = async (doubles: Partial<DoublesResponse> = {}) => {
    http.expectOne('/api/facts').flush(record(facts));
    http.expectOne('/api/facts/doubles').flush({ ...nothing, ...doubles });
    await settle();
    await answerModels();
  };
  if (broken) {
    http.expectOne('/api/facts').flush(record(facts));
    http.expectOne('/api/facts/doubles').flush(null, { status: 500, statusText: 'No' });
    await settle();
  } else {
    await answer(given);
  }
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
  // "Keep the first" and "Keep the second" retire a line, so they take a second click
  const keepOne = async (name: string, at = 0) => {
    const choice = all(`[data-test="${name}"]`)[at]!;
    choice.querySelector<HTMLButtonElement>('button')!.click();
    await settle();
    http.expectNone('/api/facts/doubles/lines');
    choice.querySelector<HTMLButtonElement>('[data-test="confirm"]')!.click();
    await settle();
  };
  const decide = (name: string, at = 0) =>
    name === 'keep-both' ? click(name, at) : keepOne(name, at);
  const merge = () => http.expectOne({ method: 'POST', url: '/api/facts/doubles/merge' });
  const merged = async () => {
    merge().flush({ proposedRevisionId: null }, { status: 201, statusText: 'Created' });
    await settle();
  };
  const refused = { status: 409, statusText: 'Conflict' };
  // what the run that is followed is asked and says
  const answerRun = async (id: string, status: string, error: string | null = null) => {
    http.expectOne(`/api/runs/${id}`).flush({ id, status, steps: [{ name: 's', status, error }] });
    await settle();
  };
  const focused = () => document.activeElement?.textContent?.replace(/\s+/g, ' ').trim();
  return {
    http,
    root,
    settle,
    answer,
    all,
    text,
    button,
    click,
    decide,
    merge,
    merged,
    refused,
    answerRun,
    focused,
  };
}

describe('DoublesPage', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  const squeezed = (element: Element) => element.textContent!.replace(/\s+/g, ' ').trim();
  // what a group says of its doubles and of the merge
  const said = (group: Element) =>
    Array.from(group.querySelectorAll('[data-test="double"], [data-test="outcome"]'), (part) =>
      part.matches('p')
        ? squeezed(part)
        : Array.from(part.querySelectorAll('p, li'), squeezed).join(' '),
    );
  const changed = (group: Element) =>
    Array.from(group.querySelectorAll('tbody.changed tr'), (row) => [
      squeezed(row.querySelector('th')!),
      ...Array.from(row.querySelectorAll('.value'), squeezed),
    ]);
  const heads = (group: Element) =>
    Array.from(group.querySelectorAll('app-fact-changes thead th'), squeezed);
  const WAITS = 'The merge makes this change wait for your approval in your record. Until then, ';
  const UNCHANGED = 'The kept one doesn’t change; the double goes.';

  it('names each thing that is there twice, and shows what the merge ends in', async () => {
    const { text, all } = await open({ given: { merges: [jobs, schools, skills] } });
    expect(all('[data-test="group"] h3').map((h) => h.textContent!.trim())).toEqual([
      'Dispatcher at Northwind',
      'Bachelor of Science at Example University',
      'Skill: Angular',
    ]);
    const [job, school, skill] = all('[data-test="group"]');
    expect(heads(job!)).toEqual(['Field', 'Now', 'After the merge']);
    expect(changed(job!)).toEqual([['Location Added', 'Not stated', 'Springfield']]);
    // the double's year is held by the month that the result gives
    expect(said(job!)).toEqual([
      'Everything the double states is in the result.',
      `${WAITS}what is in use now stays.`,
    ]);
    // the further field that a merge drops
    expect(changed(school!)).toEqual([]);
    expect(said(school!)).toEqual([
      'Not carried over from the double: Subject: Math, Physics',
      UNCHANGED,
    ]);
    expect(said(skill!)).toEqual(['Not carried over from the double: Skill: AngularJS', UNCHANGED]);
    expect(text('h2')).toContain('In your record twice');
    expect(text('section .note')!.replace(/\s+/g, ' ')).toContain(
      'Achievements of both move under one. What the kept one leaves blank, and any further skills of a ' +
        'line, are added for your approval. What it states stays as it is.',
    );
  });

  it('says when the double states nothing that the result doesn’t', async () => {
    const twice = {
      keep: double('a', job(null)),
      others: [double('b', job(null))],
      merged: job(null),
    };
    const { all } = await open({ given: { merges: [twice] } });
    const [group] = all('[data-test="group"]');
    expect(said(group!)).toEqual(['Everything the double states is in the result.', UNCHANGED]);
    expect(group!.textContent).toContain('Nothing that it states changes.');
  });

  it('says of each of several doubles what is not carried over', async () => {
    const three = {
      keep: double('a', job(null)),
      others: [double('b', job('Springfield')), double('c', job('Shelbyville'))],
      merged: job('Springfield'),
    };
    const { all } = await open({ given: { merges: [three] } });
    expect(said(all('[data-test="group"]')[0]!)).toEqual([
      'Everything double 1 states is in the result.',
      'Not carried over from double 2: Location: Shelbyville',
      `${WAITS}what is in use now stays.`,
    ]);
  });

  it('says that a kept fact which isn’t in use stays unused until the change is approved', async () => {
    const waiting = { ...jobs, keep: double('a', job(null), { inUse: false }) };
    const { all } = await open({ given: { merges: [waiting] } });
    const [group] = all('[data-test="group"]');
    expect(said(group!)).toContain(`${WAITS}the fact isn’t used.`);
    expect(heads(group!)[1]).toBe('Now');
  });

  it('says when the kept fact has a change that waits, which the merge builds on', async () => {
    const fact = {
      id: 'a',
      kind: 'employment',
      containerId: 'job',
      status: 'active',
      current: { payload: job(null) },
      newest: { id: 'rev-a', status: 'pending', payload: job(null) },
    } as FactResponse;
    const { all } = await open({ given: { merges: [jobs] }, facts: [fact] });
    expect(heads(all('[data-test="group"]')[0]!)[1]).toBe('Now, with a change that waits');
  });

  const lines = (...states: [string, FactResponse['newest']['status']][]) =>
    states.map(
      ([id, status]) =>
        ({
          id,
          kind: 'accomplishment',
          containerId: 'other',
          status: 'active',
          current: null,
          newest: { status, payload: line(id) },
        }) as FactResponse,
    );
  const moved = (other: DoubleFact, facts: FactResponse[]) => ({
    given: { merges: [{ keep: double('a', job(null)), others: [other], merged: job(null) }] },
    facts,
  });
  const elsewhere = double('b', job(null), { containerId: 'other' });

  it.each([
    [1, '1 more fact of the double moves under the kept one.'],
    [2, '2 more facts of the double move under the kept one.'],
  ])('says how many of the double’s facts move: %i', async (count, words) => {
    const facts = lines(['x', 'pending'], ['y', 'pending']).slice(0, count);
    // the double itself, and what is neither in use nor waiting, are not counted
    const double = { ...lines(['b', 'pending'])[0]!, kind: 'employment' as const };
    const { text } = await open(moved(elsewhere, [...facts, double, ...lines(['z', 'rejected'])]));
    expect(text('[data-test="moves"]')).toBe(words);
  });

  it.each([
    ['nothing else is under the double', elsewhere, []],
    ['both stand in one job', double('b', job(null)), lines(['x', 'pending'])],
  ])('says nothing of moving where %s', async (_, other, facts) => {
    const { text } = await open(moved(other, facts));
    expect(text('[data-test="moves"]')).toBe('');
  });

  it('names a double line with where it stands', async () => {
    const twice = {
      keep: double('a', line('Sorted <b>mail</b>')),
      others: [double('b', line('Sorted <b>mail</b>'))],
      merged: line('Sorted <b>mail</b>'),
    };
    const { text, root } = await open({ given: { merges: [twice] } });
    expect(text('h3')).toBe('Line in Example Works: Sorted <b>mail</b>');
    expect(root.querySelector('b')).toBeNull();
  });

  it('merges one as it was shown, and goes on to the next', async () => {
    const page = await open({ given: { merges: [jobs, schools] } });
    await page.click('merge');
    expect(page.button('merge', 1).disabled).toBe(true);
    const request = page.merge();
    expect(request.request.body).toEqual({
      keepFactId: 'a',
      otherFactIds: ['b'],
      basedOnRevisionIds: ['rev-a', 'rev-b'],
      shownRevisionIds: ['shown-a', 'shown-b'],
    });
    request.flush({ proposedRevisionId: null }, { status: 201, statusText: 'Created' });
    await page.settle();
    await page.answer({ merges: [schools] });
    expect(page.focused()).toBe('Bachelor of Science at Example University');
    expect(page.button('merge').disabled).toBe(false);
  });

  it('takes no second click of a double click for the next one', async () => {
    const page = await open({ given: { merges: [jobs] } });
    page.button('merge').dispatchEvent(new MouseEvent('click', { detail: 2 }));
    await page.settle();
    page.http.expectNone('/api/facts/doubles/merge');
  });

  it('reads the list again and says why when a merge is refused', async () => {
    const page = await open({ given: { merges: [jobs, schools] } });
    await page.click('merge', 1);
    page
      .merge()
      .flush({ message: 'Your record changed since you opened it. Look again.' }, page.refused);
    await page.settle();
    await page.answer({ merges: [jobs, schools] });
    const alert = page.all('[data-test="group"]')[1]!.querySelector('[role="alert"]')!;
    expect(alert.textContent!.trim()).toBe('Your record changed since you opened it. Look again.');
    expect(document.activeElement).toBe(alert);
    // one that is gone leaves what was said about it on the page
    await page.click('merge', 1);
    page.merge().flush({ message: 'Changed again' }, page.refused);
    await page.settle();
    await page.answer({ merges: [jobs] });
    expect(page.text('[role="alert"]')).toBe('Changed again');
    expect(document.activeElement?.getAttribute('role')).toBe('alert');
  });

  it('merges all after a second click, one after another', async () => {
    const page = await open({ given: { merges: [jobs, schools, skills] } });
    expect(page.text('app-confirm-button')).toBe('Merge all 3');
    await page.click('retire');
    page.http.expectNone('/api/facts/doubles/merge');
    await page.click('confirm');
    for (const keepFactId of ['a', 'c', 'e']) {
      const request = page.merge();
      expect(request.request.body.keepFactId).toBe(keepFactId);
      request.flush({ proposedRevisionId: null }, { status: 201, statusText: 'Created' });
      await page.settle();
    }
    await page.answer();
    expect(page.text('[data-test="done"]')).toBe('Merged all 3.');
    expect(page.focused()).toBe('Nothing is in your record twice.');
  });

  it('stops at the first one that is refused, and says how many are done', async () => {
    const page = await open({ given: { merges: [jobs, schools, skills] } });
    await page.click('retire');
    await page.click('confirm');
    await page.merged();
    page.merge().flush({ message: 'A resume entry would hold more than 40 texts.' }, page.refused);
    await page.settle();
    page.http.expectNone('/api/facts/doubles/merge');
    await page.answer({ merges: [schools, skills] });
    expect(page.text('[role="alert"]:not(app-confirm-button *)')).toBe(
      'Merged 1 of 3. A resume entry would hold more than 40 texts.',
    );
    expect(page.text('[data-test="done"]')).toBe('');
  });

  it('asks again when what there is to merge changed after the first click', async () => {
    const page = await open({
      given: { merges: [jobs, schools], run: { id: 'r', status: 'running' } },
    });
    await page.answerRun('r', 'running');
    await page.answer({ merges: [jobs, schools], run: { id: 'r', status: 'running' } });
    await page.click('retire');
    expect(page.button('confirm')).toBeDefined();
    await page.settle(1_500);
    await page.answerRun('r', 'running');
    await page.answer({ merges: [jobs, schools, skills], run: { id: 'r', status: 'running' } });
    expect(page.button('confirm')).toBeUndefined();
    expect(page.text('app-confirm-button')).toBe('Merge all 3');
  });

  it('asks again when another version is shown after the first click', async () => {
    const running = { run: { id: 'r', status: 'running' as const } };
    const page = await open({ given: { ...running, merges: [jobs, schools] } });
    await page.answerRun('r', 'running');
    await page.answer({ ...running, merges: [jobs, schools] });
    await page.click('retire');
    expect(page.button('confirm')).toBeDefined();
    await page.settle(1_500);
    await page.answerRun('r', 'running');
    // a change was rejected: the same newest revision, and the one in use is shown again
    const keep = { ...jobs.keep, shownRevisionId: 'shown-a0' };
    await page.answer({ ...running, merges: [{ ...jobs, keep }, schools] });
    expect(page.button('confirm')).toBeUndefined();
  });

  it('compares no lines while something is left to merge', async () => {
    const page = await open({ given: { merges: [jobs], lines: [pair('x', 'y')], toCompare: 1 } });
    expect(page.text('[data-test="merge-first"]')).toContain('Merge these first');
    expect(page.button('find')).toBeUndefined();
    expect(page.all('[data-test="pair"]')).toEqual([]);
    expect(page.text('app-confirm-button')).toBe('');
  });

  it('shows both lines of a pair, which is in use, and what keeping one does, once', async () => {
    const page = await open({ given: { lines: [pair('x', 'y'), pair('z', 'w')] } });
    expect(page.text('[data-test="pair"] h3')).toBe(
      'Two lines in Example Works | Two lines in Example Works',
    );
    expect(page.all('[data-test="line"]')[0]!.textContent).toContain('First, in use');
    expect(page.all('[data-test="line"]')[0]!.textContent).toContain('Line x');
    expect(page.all('[data-test="line"]')[1]!.textContent).toContain('Second, not in use yet');
    expect(page.all('[data-test="line"]')[1]!.textContent).toContain('Line y');
    expect(page.root.textContent!.match(/stops using the other/g)).toHaveLength(1);
    expect(page.all('input')).toEqual([]);
  });

  it('names a pair’s job by its title too, to tell two at one employer apart', async () => {
    const head = {
      id: 'h',
      kind: 'employment',
      containerId: 'job',
      status: 'active',
      current: { payload: job(null) },
      newest: { payload: job(null) },
    } as FactResponse;
    const page = await open({ given: { lines: [pair('x', 'y')] }, facts: [head] });
    expect(page.text('[data-test="pair"] h3')).toBe('Two lines in Dispatcher at Northwind');
  });

  it('says when a change of a line that is in use still waits', async () => {
    const fact = {
      id: 'x',
      kind: 'accomplishment',
      containerId: 'job',
      status: 'active',
      current: null,
      newest: { id: 'rev-x', status: 'pending' },
    } as FactResponse;
    const page = await open({ given: { lines: [pair('x', 'y')] }, facts: [fact] });
    expect(page.all('[data-test="line"]')[0]!.textContent).toContain(
      'First, in use, with a change that waits',
    );
  });

  it.each([
    ['keep-first', 'Stop using the second line?'],
    ['keep-second', 'Stop using the first line?'],
  ])('asks before %s retires a line', async (name, question) => {
    const page = await open({ given: { lines: [pair('x', 'y')] } });
    await page.click('retire', name === 'keep-first' ? 0 : 1);
    expect(page.text(`[data-test="${name}"] [role="alert"]`)).toBe(
      `${question} This cannot be undone.`,
    );
    await page.click('keep');
    page.http.expectNone('/api/facts/doubles/lines');
    expect(page.text(`[data-test="${name}"] [role="alert"]`)).toBe('');
  });

  it.each<[string, Partial<DoubleFact>]>([
    ['a line changed', { basedOnRevisionId: 'rev-y2', shownRevisionId: 'shown-y2' }],
    ['another version of a line is shown', { shownRevisionId: 'shown-y0' }],
  ])('asks again when %s after the first click', async (_, parts) => {
    const running = { toCompare: 1, run: { id: 'r', status: 'running' as const } };
    const page = await open({ given: { ...running, lines: [pair('x', 'y')] } });
    await page.answerRun('r', 'running');
    await page.answer({ ...running, lines: [pair('x', 'y')] });
    await page.click('retire');
    expect(page.button('confirm')).toBeDefined();
    await page.settle(1_500);
    await page.answerRun('r', 'running');
    const changed = pair('x', 'y');
    changed.second = { ...changed.second, ...parts, payload: line('Other') };
    await page.answer({ ...running, lines: [changed] });
    expect(page.button('confirm')).toBeUndefined();
  });

  // what the server still lists after each decision about the pair of x and y
  it.each([
    ['keep-both', 'both', [1, 2]],
    ['keep-first', 'first', [1, 2]],
    ['keep-second', 'second', [2]],
  ])('sends what %s says, and goes on to the next pair', async (name, keep, left) => {
    const pairs = [pair('x', 'y'), pair('x', 'v'), pair('z', 'w')];
    const page = await open({ given: { lines: pairs } });
    await page.decide(name);
    const request = page.http.expectOne({ method: 'POST', url: '/api/facts/doubles/lines' });
    expect(request.request.body).toEqual({
      first: { factId: 'x', basedOnRevisionId: 'rev-x', shownRevisionId: 'shown-x' },
      second: { factId: 'y', basedOnRevisionId: 'rev-y', shownRevisionId: 'shown-y' },
      keep,
    });
    expect(page.button('keep-both', 2).disabled).toBe(true);
    expect(page.all<HTMLButtonElement>('[data-test="keep-first"] button')[0]!.disabled).toBe(true);
    request.flush(null, { status: 204, statusText: 'No Content' });
    await page.settle();
    await page.answer({ lines: left.map((at) => pairs[at]!) });
    expect(page.all('[data-test="pair"]')).toHaveLength(left.length);
    expect(document.activeElement).toBe(page.root.querySelector('[data-test="pair"] h3'));
  });

  it('goes on to the pair after the decided one, or else to what follows', async () => {
    const pairs = [pair('x', 'y'), pair('v', 'u'), pair('z', 'w')];
    const page = await open({ given: { lines: pairs } });
    const decide = async (at: number, left: typeof pairs) => {
      await page.decide('keep-first', at);
      page.http.expectOne('/api/facts/doubles/lines').flush(null);
      await page.settle();
      await page.answer({ lines: left });
    };
    await decide(1, [pairs[0]!, pairs[2]!]);
    expect(document.activeElement).toBe(page.all('[data-test="pair"] h3')[1]);
    await decide(1, [pairs[0]!]);
    expect(page.focused()).toBe('Lines that may say the same');
    await decide(0, []);
    expect(page.focused()).toBe('Nothing is in your record twice.');
  });

  it('reads the list again and says why when a decision is refused', async () => {
    const page = await open({ given: { lines: [pair('x', 'y')] } });
    await page.decide('keep-first');
    page.http
      .expectOne('/api/facts/doubles/lines')
      .flush({ message: 'These lines changed since you opened them. Look again.' }, page.refused);
    await page.settle();
    await page.answer({ lines: [pair('x', 'y')] });
    expect(page.text('[data-test="pair"] [role="alert"]')).toBe(
      'These lines changed since you opened them. Look again.',
    );
  });

  it('says that nothing is there twice, and where to go', async () => {
    const page = await open();
    expect(page.text('[data-test="none"]')).toBe('Nothing is in your record twice.');
    expect(page.root.querySelector('a[href="/facts/gaps"]')!.textContent).toBe('Fill the gaps');
    expect(page.root.querySelector('a[href="/facts"]')).not.toBeNull();
    expect(page.all('h2')).toEqual([]);
  });

  it('offers to load again when the list can’t be loaded', async () => {
    const page = await open({ broken: true });
    expect(page.text('[role="alert"]')).toContain('HTTP 500');
    expect(page.text('[data-test="none"]')).toBe('');
    await page.click('load-again');
    await page.answer();
    expect(page.text('[role="alert"]')).toBe('');
    expect(page.text('[data-test="none"]')).toBe('Nothing is in your record twice.');
  });

  it('compares lines on a click, and shows pairs while the run goes on', async () => {
    const page = await open({ given: { toCompare: 2 } });
    expect(page.text('app-model-note')).toContain('A model on your network');
    expect(page.button('find').textContent!.trim()).toBe('Compare my lines');
    expect(page.text('[data-test="none"]')).toBe('');
    await page.click('find');
    expect(page.button('find').disabled).toBe(true);
    page.http
      .expectOne({ method: 'POST', url: '/api/facts/doubles/find' })
      .flush({ runId: 'r1' }, { status: 201, statusText: 'Created' });
    await page.settle();
    await page.answer({ toCompare: 2, run: { id: 'r1', status: 'queued' } });
    expect(page.button('find')).toBeUndefined();
    expect(document.activeElement?.classList).toContain('comparing');
    await page.answerRun('r1', 'running');
    await page.answer({
      lines: [pair('x', 'y')],
      toCompare: 1,
      run: { id: 'r1', status: 'running' },
    });
    expect(page.all('[data-test="pair"]')).toHaveLength(1);
    await page.settle(1_500);
    await page.answerRun('r1', 'succeeded');
    await page.answer({
      lines: [pair('x', 'y')],
      toCompare: 1,
      run: { id: 'r1', status: 'succeeded' },
    });
    expect(page.text('[data-test="run-state"]')).toBe('Done.');
    expect(page.button('find').textContent!.trim()).toBe('Compare the rest');
  });

  it('starts no second read of the list while one is on its way', async () => {
    const running = { toCompare: 1, run: { id: 'r1', status: 'running' as const } };
    const page = await open({ given: running });
    await page.answerRun('r1', 'running');
    await page.settle(1_500);
    await page.answerRun('r1', 'running');
    // one read for both answers: a slow one is not dropped for a newer one time after time
    await page.answer(running);
  });

  it('says why a comparison failed, and offers the rest', async () => {
    const failed = { toCompare: 1, run: { id: 'r1', status: 'failed' as const } };
    const page = await open({ given: failed });
    await page.answerRun('r1', 'failed', 'The model did not answer');
    await page.answer(failed);
    expect(page.text('[data-test="run-state"]')).toContain('The model did not answer');
    expect(page.button('find').textContent!.trim()).toBe('Compare the rest');
  });

  it('follows the comparison that was started elsewhere', async () => {
    const page = await open({ given: { toCompare: 1 } });
    await page.click('find');
    page.http
      .expectOne('/api/facts/doubles/find')
      .flush({ message: 'Your lines are already being compared' }, page.refused);
    await page.settle();
    await page.answer({ toCompare: 1, run: { id: 'r2', status: 'running' } });
    await page.answerRun('r2', 'running');
    await page.answer({ toCompare: 1, run: { id: 'r2', status: 'running' } });
    expect(page.button('find')).toBeUndefined();
    expect(page.text('[role="alert"]')).toBe('');
    expect(page.text('[data-test="run-state"]')).toContain('Working on it');
  });

  it('shows the comparison that it started, also one that is over before the next read', async () => {
    const failed = { toCompare: 2, run: { id: 'r1', status: 'failed' as const } };
    const page = await open({ given: failed });
    await page.answerRun('r1', 'failed', 'The model did not answer');
    await page.answer(failed);
    await page.click('find');
    page.http.expectOne('/api/facts/doubles/find').flush({ runId: 'r2' });
    await page.settle();
    const done = { run: { id: 'r2', status: 'succeeded' as const } };
    await page.answer(done);
    await page.answerRun('r2', 'succeeded');
    await page.answer(done);
    expect(page.text('[data-test="run-state"]')).toBe('Done.');
  });

  it('says why a comparison can’t be started', async () => {
    const page = await open({ given: { toCompare: 1 } });
    await page.click('find');
    page.http
      .expectOne('/api/facts/doubles/find')
      .flush({ message: 'Not now' }, { status: 500, statusText: 'No' });
    await page.settle();
    expect(page.text('[role="alert"]')).toBe('Not now');
    expect(page.button('find').disabled).toBe(false);
  });

  it('compares nothing without a model on your network', async () => {
    const page = await open({ given: { toCompare: 1 }, locality: 'external' });
    expect(page.text('app-model-note')).toContain('needs a model on your network');
    expect(page.button('find').disabled).toBe(true);
  });
});
