import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type {
  DoublesResponse,
  FactPayload,
  FactResponse,
  FactRevisionResponse,
} from '@resumetailor/shared';
import { FactsPage } from './facts.page';

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;

const result = (text: string): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text,
  use: 'free',
  action: 'cut',
  object: 'page load time',
  method: null,
  context: null,
  skills: ['TypeScript'],
  period: null,
  metrics: [
    {
      type: 'change',
      id: '3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a01',
      by: 30,
      unit: '%',
      direction: 'decrease',
      subject: 'page load time',
      period: null,
    },
  ],
});
const revision = (
  id: string,
  text: string,
  status: FactRevisionResponse['status'],
  number = 1,
): FactRevisionResponse => ({
  id,
  number,
  payload: result(text),
  source: { kind: 'manual' },
  status,
  note: null,
  createdAt: '2026-12-22T00:00:00Z',
});
// `previous` is the version before the newest, where nothing is in use and it wasn't rejected
const factOf = (
  id: string,
  newest: FactRevisionResponse,
  current: FactRevisionResponse | null = null,
  status: FactResponse['status'] = 'active',
  previous: FactRevisionResponse | null = null,
): FactResponse => ({
  id,
  kind: 'accomplishment',
  containerId: 'job',
  status,
  current,
  newest,
  // as the API fills it
  before:
    newest.status === 'pending' && newest.number > 1
      ? ((current ?? previous)?.payload ?? null)
      : null,
});

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  fixture.detectChanges();
}

const NO_DOUBLES: DoublesResponse = { run: null, merges: [], lines: [], toCompare: 0 };
// only their number counts for the link
const doubles = (merges: number, lines: number, toCompare = 0) =>
  ({
    run: null,
    merges: Array.from({ length: merges }, () => ({})),
    lines: Array.from({ length: lines }, () => ({})),
    toCompare,
  }) as DoublesResponse;

async function render(facts: FactResponse[]) {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(FactsPage);
  fixture.detectChanges();
  // the record, and with it how many facts lack something and what is there twice
  const answer = async (list = facts, lacking = 0, doubles = NO_DOUBLES) => {
    http
      .expectOne('/api/facts')
      .flush({ containers: [{ id: 'job', kind: 'job', name: 'Example Works' }], facts: list });
    await settle(fixture);
    http
      .expectOne('/api/facts/gaps')
      .flush({ run: null, items: Array.from({ length: lacking }, () => ({})) });
    http.expectOne('/api/facts/doubles').flush(doubles);
    await settle(fixture);
  };
  await answer();
  const root = fixture.nativeElement as HTMLElement;
  const click = async (name: string, index = 0) => {
    root.querySelectorAll<HTMLButtonElement>(`[data-test="${name}"]`)[index]!.click();
    await settle(fixture);
  };
  const versions = () =>
    Array.from(root.querySelectorAll('[data-test="version"]'), (version) => [
      version.querySelector('.mark')!.textContent,
      version.querySelector('.main')!.textContent,
    ]);
  return { fixture, http, root, answer, click, versions };
}

describe('FactsPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('links to filling the gaps with how many facts lack something', async () => {
    const { root, answer, click, http, fixture } = await render([
      factOf('f', revision('r1', 'Text', 'pending')),
    ]);
    const link = () => root.querySelector('[data-test="gaps"]');
    expect(link()).toBeNull();
    await click('approve');
    http.expectOne('/api/facts/revisions/r1/decision').flush(null);
    await settle(fixture);
    await answer([], 41);
    expect(link()!.textContent!.trim()).toBe('Fill the gaps (41)');
    expect(link()!.getAttribute('href')).toBe('/facts/gaps');
  });

  it('links to filling the gaps also when they can’t be counted', async () => {
    const { root, http, fixture, click } = await render([
      factOf('f', revision('r1', 'Text', 'pending')),
    ]);
    await click('approve');
    http.expectOne('/api/facts/revisions/r1/decision').flush(null);
    await settle(fixture);
    http.expectOne('/api/facts').flush({ containers: [], facts: [] });
    await settle(fixture);
    http.expectOne('/api/facts/gaps').flush(null, { status: 500, statusText: 'No' });
    http.expectOne('/api/facts/doubles').flush(null, { status: 500, statusText: 'No' });
    await settle(fixture);
    expect(root.querySelector('[data-test="gaps"]')!.textContent!.trim()).toBe('Fill the gaps');
    const link = root.querySelector('[data-test="doubles"]')!;
    expect(link.textContent!.trim()).toBe('Doubles');
    expect(link.getAttribute('href')).toBe('/facts/doubles');
  });

  it.each([
    ['how many there are to merge and to decide', doubles(2, 5), 'Doubles (7)'],
    ['no number where lines are only left to compare', doubles(0, 0, 3), 'Doubles'],
    ['nothing where nothing is there twice or left to compare', doubles(0, 0), undefined],
  ])('links to the doubles with %s', async (_, counted, text) => {
    const { root, answer, click, http, fixture } = await render([
      factOf('f', revision('r1', 'Text', 'pending')),
    ]);
    const link = () => root.querySelector('[data-test="doubles"]');
    expect(link()).toBeNull();
    await click('approve');
    http.expectOne('/api/facts/revisions/r1/decision').flush(null);
    await settle(fixture);
    await answer([], 0, counted);
    expect(link()?.textContent!.trim()).toBe(text);
  });

  const squeezed = (element: Element) => element.textContent!.replace(/\s+/g, ' ').trim();
  const heads = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('app-fact-changes thead th'), squeezed);
  const changes = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('tbody.changed tr'), (row) => [
      squeezed(row.querySelector('th')!),
      ...Array.from(row.querySelectorAll('.value'), squeezed),
    ]);
  // every button is described by something that is on the page
  const describedAll = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[aria-describedby]'), (button) =>
      root.querySelector(`#${button.getAttribute('aria-describedby')}`),
    ).every((target) => target !== null);

  it('shows a waiting change of a fact in use field by field', async () => {
    const { versions, root } = await render([
      factOf('f', revision('r2', 'New text', 'pending', 2), revision('r1', 'Old text', 'approved')),
    ]);
    expect(versions()).toEqual([['Waiting', 'New text']]);
    expect(heads(root)).toEqual(['Field', 'In use now', 'After you approve']);
    expect(changes(root)).toEqual([['Line Changed', 'Old text', 'New text']]);
    expect(root.querySelector('tbody.same')!.textContent).toContain(
      'reduced page load time by 30%',
    );
    expect(root.querySelector('[data-test="summary"]')!.textContent).toContain(
      '1 in use, 1 waiting for you',
    );
    expect(root.querySelector('h2')!.textContent).toBe('Example Works');
    for (const name of ['approve', 'reject', 'edit', 'retire']) {
      const id = root.querySelector(`[data-test="${name}"]`)!.getAttribute('aria-describedby')!;
      expect(squeezed(root.querySelector(`#${id}`)!)).toBe('New text');
    }
    expect(describedAll(root)).toBe(true);
    expect(root.querySelector('[data-test="reject-drops"]')).toBeNull();
  });

  it('compares a change of a fact that was never in use with the version before', async () => {
    const before = revision('r1', 'First text', 'superseded');
    const { root } = await render([
      factOf('f', revision('r2', 'Second text', 'pending', 2), null, 'active', before),
    ]);
    expect(heads(root)).toEqual(['Field', 'Now, not in use yet', 'After you approve']);
    expect(changes(root)).toEqual([['Line Changed', 'First text', 'Second text']]);
    expect(squeezed(root.querySelector('[data-test="reject-drops"]')!)).toBe(
      'Rejecting drops this fact, not only the change.',
    );
    expect(describedAll(root)).toBe(true);
  });

  it.each([
    ['a fact that waits for the first time', factOf('f', revision('r1', 'Text', 'pending'))],
    [
      'a change of a rejected version',
      factOf('f', revision('r2', 'Text', 'pending', 2), null, 'active', null),
    ],
    [
      'a fact in use',
      factOf('f', revision('r1', 'Text', 'approved'), revision('r1', 'Text', 'approved')),
    ],
  ])('shows %s as text, with nothing to compare', async (_, fact) => {
    const { root, versions } = await render([fact]);
    expect(versions()).toHaveLength(1);
    expect(root.querySelector('app-fact-changes')).toBeNull();
    expect(root.querySelector('[data-test="reject-drops"]')).toBeNull();
    expect(root.textContent).toContain('Result: reduced page load time by 30%');
    expect(describedAll(root)).toBe(true);
  });

  it('shows a retired fact with a change as it is', async () => {
    const current = revision('r1', 'Old text', 'approved');
    const { root, versions, fixture } = await render([
      factOf('f', revision('r2', 'New text', 'pending', 2), current, 'retired'),
    ]);
    const box = root.querySelector<HTMLInputElement>('input[name="all"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(versions()).toEqual([
      ['Retired', 'Old text'],
      ['Retired', 'New text'],
    ]);
    expect(root.querySelector('app-fact-changes')).toBeNull();
  });

  it('keeps the changes in view while the change is edited', async () => {
    const { root, click } = await render([
      factOf('f', revision('r2', 'New text', 'pending', 2), revision('r1', 'Old text', 'approved')),
    ]);
    await click('edit');
    expect(root.querySelector('form')).not.toBeNull();
    expect(changes(root)).toEqual([['Line Changed', 'Old text', 'New text']]);
    expect(root.querySelector<HTMLTextAreaElement>('[name="text"]')!.value).toBe('New text');
  });

  it('approves the version that is shown, and loads the result', async () => {
    const { http, click, answer, versions, fixture } = await render([
      factOf('f', revision('r1', 'Text', 'pending')),
    ]);
    await click('approve');
    // a second click while it is saved sends nothing
    await click('approve');
    const req = http.expectOne('/api/facts/revisions/r1/decision');
    expect(req.request.body).toEqual({ decision: 'approved' });
    req.flush(null);
    await settle(fixture);
    const approved = revision('r1', 'Text', 'approved');
    await answer([factOf('f', approved, approved)]);
    expect(versions()).toEqual([['In use', 'Text']]);
  });

  it('approves a whole group, and says where it stopped', async () => {
    const { http, click, answer, root, fixture } = await render([
      factOf('a', revision('r1', 'One', 'pending')),
      factOf('b', revision('r2', 'Two', 'pending')),
      factOf('c', revision('r3', 'Three', 'pending')),
    ]);
    await click('approve-all');
    http.expectOne('/api/facts/revisions/r1/decision').flush(null);
    await settle(fixture);
    http
      .expectOne('/api/facts/revisions/r2/decision')
      .flush({ message: 'This fact was changed since' }, { status: 409, statusText: 'Conflict' });
    await settle(fixture);
    http.expectNone('/api/facts/revisions/r3/decision');
    await answer();
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('changed since');
  });

  const lacking = (id: string, revisionId: string) => {
    const made = revision(revisionId, 'Unsplit line', 'pending');
    return factOf(id, {
      ...made,
      payload: { ...(made.payload as Accomplishment), action: null, object: null },
    });
  };

  it('says what a waiting fact lacks, and leaves it out of "Approve all"', async () => {
    const { http, click, root, fixture, answer } = await render([
      factOf('a', revision('r1', 'One', 'pending')),
      factOf('b', revision('r2', 'Two', 'pending')),
      lacking('c', 'r3'),
    ]);
    const notes = Array.from(root.querySelectorAll('[data-test="fact"]'), (row) =>
      row.querySelector('[data-test="missing"]')?.textContent?.trim(),
    );
    expect(notes).toEqual([
      undefined,
      undefined,
      'To approve this, fill in “What you did (verb)” and “What it was”, or mark it “Quote only”.',
    ]);
    expect(root.querySelector('[data-test="approve-all"]')!.textContent).toContain('Approve all 2');
    await click('approve-all');
    http.expectOne('/api/facts/revisions/r1/decision').flush(null);
    await settle(fixture);
    http.expectOne('/api/facts/revisions/r2/decision').flush(null);
    await settle(fixture);
    http.expectNone('/api/facts/revisions/r3/decision');
    await answer();
  });

  it('shows why the server refused to approve a fact that lacks parts', async () => {
    const { http, click, root, fixture, answer } = await render([lacking('c', 'r3')]);
    await click('approve');
    const message = 'To approve this, fill in “What it was”, or mark it “Quote only”.';
    http
      .expectOne('/api/facts/revisions/r3/decision')
      .flush({ message }, { status: 422, statusText: 'Unprocessable Entity' });
    await settle(fixture);
    await answer();
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('What it was');
  });

  it('notes each number that no result holds beside a free fact that waits', async () => {
    const line = 'Led 12 engineers and cut p95 by 30%';
    const waiting = revision('r1', line, 'pending');
    const approved = revision('r2', line, 'approved');
    const quoted = revision('r3', line, 'pending');
    const { root } = await render([
      factOf('a', waiting),
      factOf('b', approved, approved),
      factOf('c', {
        ...quoted,
        payload: { ...(quoted.payload as Accomplishment), use: 'quote_only' },
      }),
    ]);
    const notes = Array.from(root.querySelectorAll('[data-test="fact"]'), (row) =>
      Array.from(row.querySelectorAll('[data-test="uncovered"]'), (note) =>
        note.textContent!.trim(),
      ),
    );
    expect(notes).toEqual([
      [
        "“12”: This number can't be used until you add it as a result.",
        "“p95”: This number can't be used until you add it as a result.",
      ],
      [],
      [],
    ]);
  });

  it('says which job has no employer, in use and waiting', async () => {
    const job = (id: string, employer: string | null, status: 'pending' | 'approved') => {
      const payload: FactPayload = {
        kind: 'employment',
        schemaVersion: 1,
        employer,
        title: 'Designer',
        location: null,
        period: { start: null, end: null },
      };
      const version = { ...revision(`r-${id}`, '', status), payload };
      return {
        ...factOf(id, version, status === 'approved' ? version : null),
        kind: 'employment' as const,
      };
    };
    const { root } = await render([
      job('a', null, 'pending'),
      job('b', null, 'approved'),
      job('c', 'Example Works', 'approved'),
    ]);
    const notes = Array.from(
      root.querySelectorAll('[data-test="fact"]'),
      (row) => row.querySelector('[data-test="no-employer"]')?.textContent!.trim() ?? null,
    );
    expect(notes).toEqual(['This job has no employer.', 'This job has no employer.', null]);
  });

  it('marks a line that is only quoted', async () => {
    const made = revision('r1', 'Head of a new team', 'pending');
    const { root } = await render([
      factOf('f', {
        ...made,
        payload: { ...(made.payload as Accomplishment), use: 'quote_only', action: null },
      }),
    ]);
    expect(root.textContent).toContain('Quote only');
    expect(root.querySelector('[data-test="missing"]')).toBeNull();
  });

  it('sends an edit with its numbers as fields, and keeps the form open when it is refused', async () => {
    const { http, click, root, fixture, answer } = await render([
      factOf('f', revision('r1', 'Text', 'pending')),
    ]);
    await click('edit');
    const field = (name: string) => root.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    const type = (name: string, value: string) => {
      field(name).value = value;
      field(name).dispatchEvent(new Event('input', { bubbles: true }));
    };
    const save = async () => {
      root
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await settle(fixture);
    };
    type('text', 'Better text');
    type('by', 'thirty');
    await save();
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('enter a number');

    type('by', '35.5');
    type('context', 'the store');
    type('skills', 'TypeScript\n\nHazard analysis (HAZOP, FMEA)');
    await save();
    const refused = http.expectOne('/api/facts/f/revisions');
    const payload = result('Better text') as Extract<FactPayload, { kind: 'accomplishment' }>;
    expect(refused.request.body).toEqual({
      basedOnRevisionId: 'r1',
      payload: {
        ...payload,
        skills: ['TypeScript', 'Hazard analysis (HAZOP, FMEA)'],
        context: 'the store',
        metrics: [{ ...payload.metrics[0], by: 35.5 }],
      },
    });
    refused.flush({ message: 'Too long' }, { status: 400, statusText: 'Bad Request' });
    await settle(fixture);
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('Too long');
    expect([field('text').value, field('by').value]).toEqual(['Better text', '35.5']);

    await save();
    http.expectOne('/api/facts/f/revisions').flush({ revisionId: 'r2' });
    await settle(fixture);
    await answer();
    expect(root.querySelector('form')).toBeNull();
  });

  it('keeps what is typed while another fact is decided', async () => {
    const facts = () => [
      factOf('a', revision('r1', 'One', 'pending')),
      factOf('b', revision('r2', 'Two', 'pending')),
    ];
    const { http, click, root, fixture, answer } = await render(facts());
    await click('edit');
    const value = () => root.querySelector<HTMLInputElement>('[name="by"]')!;
    value().value = '77';
    value().dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
    // the first fact shows its form, so this is the button of the second
    await click('approve');
    http.expectOne('/api/facts/revisions/r2/decision').flush(null);
    await settle(fixture);
    await answer(facts());
    expect(value().value).toBe('77');
  });

  it('saves over the newer version once it was shown, with what was typed', async () => {
    const { http, click, root, fixture, answer, versions } = await render([
      factOf('f', revision('r1', 'Text', 'pending')),
    ]);
    await click('edit');
    const text = () => root.querySelector<HTMLTextAreaElement>('[name="text"]')!;
    const save = async () => {
      root
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await settle(fixture);
    };
    text().value = 'Mine';
    text().dispatchEvent(new Event('input', { bubbles: true }));
    await save();
    http
      .expectOne('/api/facts/f/revisions')
      .flush({ message: 'Changed since you opened it' }, { status: 409, statusText: 'Conflict' });
    await settle(fixture);
    const mine = revision('r1', 'Text', 'superseded');
    await answer([factOf('f', revision('r2', 'Theirs', 'pending', 2), null, 'active', mine)]);
    expect(versions()).toEqual([['Waiting', 'Theirs']]);
    expect(text().value).toBe('Mine');
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('Changed since');
    await save();
    const again = http.expectOne('/api/facts/f/revisions');
    expect(again.request.body).toMatchObject({
      basedOnRevisionId: 'r2',
      payload: { text: 'Mine' },
    });
    again.flush({ revisionId: 'r3' });
    await settle(fixture);
    await answer();
  });

  it('shows a newer version that was rejected before it saves over it', async () => {
    const current = revision('r1', 'Old text', 'approved');
    const { http, click, root, fixture, answer, versions } = await render([
      factOf('f', current, current),
    ]);
    await click('edit');
    const box = root.querySelector<HTMLTextAreaElement>('[name="text"]')!;
    box.value = 'Mine';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    const save = async () => {
      root
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await settle(fixture);
    };
    await save();
    http
      .expectOne('/api/facts/f/revisions')
      .flush({ message: 'Changed since you opened it' }, { status: 409, statusText: 'Conflict' });
    await settle(fixture);
    const theirs = () => [factOf('f', revision('r2', 'Theirs', 'rejected', 2), current)];
    await answer(theirs());
    expect(versions()).toEqual([
      ['In use', 'Old text'],
      ['Rejected', 'Theirs'],
    ]);
    await save();
    const again = http.expectOne('/api/facts/f/revisions');
    expect(again.request.body).toMatchObject({ basedOnRevisionId: 'r2' });
    again.flush({ revisionId: 'r3' });
    await settle(fixture);
    // once the form is gone, the rejected version is only in the history again
    await answer(theirs());
    expect(versions()).toEqual([['In use', 'Old text']]);
  });

  it('shows no old rejected change when a save is refused for another reason', async () => {
    const current = revision('r1', 'Text', 'approved');
    const facts = (status: FactResponse['status']) => [
      factOf('f', revision('r2', 'Turned down', 'rejected', 2), current, status),
    ];
    const { http, click, root, fixture, answer, versions } = await render(facts('active'));
    await click('edit');
    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    http
      .expectOne('/api/facts/f/revisions')
      .flush({ message: 'This fact is retired' }, { status: 409, statusText: 'Conflict' });
    await settle(fixture);
    await answer(facts('retired'));
    expect(versions()).toEqual([['Retired', 'Text']]);
  });

  it('describes every button by a version that is on the page', async () => {
    const current = revision('r1', 'In use', 'approved');
    const { root, fixture } = await render([
      factOf('a', revision('r2', 'Rejected change', 'rejected', 2), current),
      factOf(
        'b',
        revision('r4', 'Waiting change', 'pending', 2),
        revision('r3', 'Old', 'approved'),
      ),
      factOf('c', revision('r5', 'Rejected', 'rejected')),
      factOf('d', revision('r6', 'Waiting', 'pending')),
    ]);
    const box = root.querySelector<HTMLInputElement>('input[name="all"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await settle(fixture);
    const described = Array.from(root.querySelectorAll('[data-test="fact"]'), (row) =>
      Array.from(row.querySelectorAll('[data-test="edit"]'), (button) => {
        const id = button.getAttribute('aria-describedby')!;
        return root.querySelector(`#${id} .main`)?.textContent;
      }),
    );
    expect(described).toEqual([['In use'], ['Waiting change'], ['Rejected'], ['Waiting']]);
    for (const button of Array.from(root.querySelectorAll('[aria-describedby]'))) {
      expect(root.querySelector(`#${button.getAttribute('aria-describedby')}`)).not.toBeNull();
    }
  });

  it('keeps the open form and says why when the fact was retired elsewhere', async () => {
    const { http, click, root, fixture, answer } = await render([
      factOf('f', revision('r1', 'Text', 'pending')),
    ]);
    await click('edit');
    const box = root.querySelector<HTMLTextAreaElement>('[name="text"]')!;
    box.value = 'Mine';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    http
      .expectOne('/api/facts/f/revisions')
      .flush({ message: 'This fact is retired' }, { status: 409, statusText: 'Conflict' });
    await settle(fixture);
    await answer([factOf('f', revision('r1', 'Text', 'pending'), null, 'retired')]);
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('retired');
    expect(root.querySelector<HTMLTextAreaElement>('[name="text"]')!.value).toBe('Mine');
  });

  it('stops using a fact only after a second click', async () => {
    const current = revision('r1', 'Text', 'approved');
    const { http, click, root, fixture, answer } = await render([factOf('f', current, current)]);
    await click('retire');
    http.expectNone('/api/facts/f/retire');
    expect(root.textContent).toContain('cannot be undone');
    await click('keep');
    expect(root.textContent).not.toContain('cannot be undone');
    await click('retire');
    await click('confirm');
    http.expectOne('/api/facts/f/retire').flush(null);
    await settle(fixture);
    await answer([factOf('f', current, current, 'retired')]);
  });

  it('goes back to the version in use once a change is rejected', async () => {
    const { versions, click, root } = await render([
      factOf(
        'f',
        revision('r2', 'New text', 'rejected', 2),
        revision('r1', 'Old text', 'approved'),
      ),
    ]);
    expect(versions()).toEqual([['In use', 'Old text']]);
    await click('edit');
    expect(root.querySelector<HTMLTextAreaElement>('[name="text"]')!.value).toBe('Old text');
  });

  it('hides what was rejected or retired until it is asked for', async () => {
    const old = revision('r9', 'Retired one', 'approved');
    const { root, versions, fixture } = await render([
      factOf('a', revision('r1', 'Rejected one', 'rejected')),
      factOf('b', old, old, 'retired'),
    ]);
    expect(versions()).toEqual([]);
    const box = root.querySelector<HTMLInputElement>('input[name="all"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(versions()).toEqual([
      ['Rejected', 'Rejected one'],
      ['Retired', 'Retired one'],
    ]);
    // a rejected fact can be edited again, a retired one can't
    expect(root.querySelectorAll('[data-test="edit"]')).toHaveLength(1);
  });

  it('shows the history of a fact', async () => {
    const current = revision('r2', 'Now', 'approved', 2);
    const { http, click, root, fixture } = await render([factOf('f', current, current)]);
    await click('history');
    http.expectOne('/api/facts/f/revisions').flush([current, revision('r1', 'Before', 'rejected')]);
    await settle(fixture);
    const list = root.querySelector('[data-test="history-list"]')!.textContent!;
    expect(list).toMatch(/Version 2, Approved\s+Now[^]*Version 1, Rejected\s+Before/);
  });

  it('shows a project’s own fact first among its facts, with its link as text', async () => {
    const url = 'https://code.example.org/sample/tool';
    const project: FactRevisionResponse = {
      ...revision('r2', '', 'pending'),
      payload: {
        kind: 'project',
        schemaVersion: 1,
        name: 'Sample Tool',
        period: { start: '2022', end: 'present' },
        url,
      },
    };
    // the list comes in no order that would put it first
    const { versions, root } = await render([
      factOf('a', revision('r1', 'One', 'pending')),
      { ...factOf('p', project), kind: 'project' },
      factOf('b', revision('r3', 'Two', 'pending')),
    ]);
    expect(versions()).toEqual([
      ['Waiting', 'Sample Tool'],
      ['Waiting', 'One'],
      ['Waiting', 'Two'],
    ]);
    expect(root.textContent).toContain(url);
    expect(root.querySelector(`a[href="${url}"]`)).toBeNull();
    expect(root.querySelector('[data-test="approve-all"]')!.textContent).toContain('Approve all 3');
  });

  it('leads to the import when there is nothing yet', async () => {
    const { root } = await render([]);
    const link = root.querySelector('.actions a[href="/import"]')!;
    expect(link).toBe(root.querySelector('a.button'));
    expect(link.classList).toContain('primary');
  });

  it('keeps the link to the import among the actions of a record with facts', async () => {
    const { root } = await render([factOf('f', revision('r1', 'Text', 'approved'))]);
    const link = root.querySelector('.actions a[href="/import"]')!;
    expect(link.textContent!.trim()).toBe('Import a resume');
    // the next step is no longer the import
    expect(link.classList).not.toContain('primary');
  });
});
