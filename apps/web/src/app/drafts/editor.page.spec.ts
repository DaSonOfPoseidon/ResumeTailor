import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type {
  DraftResponse,
  DraftStatusResponse,
  FactsResponse,
  VersionSummary,
} from '@resumetailor/shared';
import { EditorPage, leaveGuard } from './editor.page';
import {
  draft,
  fact,
  facts,
  flagged,
  MARKUP,
  skill,
  skillClaim,
  truth,
  unchecked,
  units,
} from './testing';

@Component({ template: 'elsewhere' })
class Elsewhere {}

const STATUS: DraftStatusResponse = {
  draftId: 'd1',
  tailor: { id: 't1', status: 'succeeded' },
  verify: null,
};

// the models of the tasks: by default both are set, and on the network
async function open(
  data = draft(),
  record = facts(),
  status = STATUS,
  named = true,
  versions: VersionSummary[] = [],
) {
  vi.useFakeTimers();
  let blobs = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++blobs}`);
  URL.revokeObjectURL = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([
        { path: 'applications/:id/draft', component: EditorPage, canDeactivate: [leaveGuard] },
        { path: '**', component: Elsewhere },
      ]),
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  const harness = await RouterTestingHarness.create('/applications/a1/draft');
  const root = harness.routeNativeElement!;
  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    harness.detectChanges();
  };
  const sent = (method: string, path: string) =>
    http.expectOne((r) => r.method === method && r.url === `/api/${path}`);
  const none = (method: string, path: string) =>
    http.expectNone((r) => r.method === method && r.url === `/api/${path}`);
  const answer = async (method: string, path: string, body: unknown, code = 200) => {
    const request = sent(method, path);
    request.flush(body as object, { status: code, statusText: 'x' });
    await tick();
    return request.request.body as Record<string, unknown>;
  };
  // the names of the models that tailoring and checking would use
  const answerModels = async (tasks = ['tailor_entry', 'truth_check']) => {
    for (const request of http.match((r) => r.url.startsWith('/api/settings/'))) {
      const name = request.request.url.split('/').at(-1);
      request.flush(
        name === 'tasks'
          ? tasks.map((taskName) => ({
              taskName,
              modelConfigId: 'm1',
              fallbackModelConfigIds: [],
            }))
          : name === 'models'
            ? [{ id: 'm1', providerId: 'p1', providerName: 'host', label: 'S', status: 'active' }]
            : [{ id: 'p1', locality: 'local' }],
      );
    }
    await tick();
  };
  const load = async (next: DraftStatusResponse, nextFacts: FactsResponse) => {
    await answer('GET', 'applications/a1/draft-status', next);
    await answer('GET', 'facts', nextFacts);
  };
  await tick();
  await load(status, record);
  if (status.draftId) {
    await answer('GET', 'applications/a1/draft', data);
    await answer('GET', 'applications/a1/versions', versions);
  }
  if (named) {
    await answerModels();
  }

  const all = <T extends Element = HTMLElement>(selector: string, within: Element = root) =>
    Array.from(within.querySelectorAll<T>(selector));
  const text = (selector: string, within: Element = root) =>
    (within.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const card = (id: string) => root.querySelector<HTMLElement>(`#unit-${id}`)!;
  const field = (id: string) => card(id).querySelector('textarea')!;
  const click = async (name: string, within: Element = root, index = 0) => {
    all<HTMLButtonElement>(`[data-test="${name}"]`, within)[index]!.click();
    await tick();
  };
  // the first click of a button that asks, then its answer
  const confirm = async (wrapper: string, within: Element = root) => {
    const outer = within.querySelector(`[data-test="${wrapper}"]`)!;
    await click('retire', outer);
    await click('confirm', outer);
  };
  const type = async (id: string, value: string) => {
    const input = field(id);
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
  };
  return {
    http,
    harness,
    root,
    tick,
    sent,
    none,
    answer,
    answerModels,
    load,
    all,
    text,
    card,
    field,
    click,
    confirm,
    type,
  };
}

// the draft as the server answers a saved text
const saved = (id: string, text: string, revision = 2): DraftResponse => {
  const next = draft(
    { revision: 6 },
    units().map((u) => (u.id === id ? { ...u, text, revision } : u)),
  );
  next.truth[id] = unchecked();
  return next;
};

// a draft with two skills: one ready, and one whose name holds markup and is not checked yet
const withSkills = (second = unchecked()) => {
  const data = draft();
  data.document.sections[3]!.entries[0]!.units = [skill('s1', 'Go'), skill('s2', MARKUP)];
  Object.assign(data.truth, { s1: truth(), s2: second });
  Object.assign(data.checks, { s1: [], s2: [] });
  return data;
};
const SKILLS = () => facts([skillClaim('s1', 'Go'), skillClaim('s2', MARKUP)]);

// the fact that heads the entry of the same id
const employment = (id: string) =>
  fact(id, {
    kind: 'employment',
    schemaVersion: 1,
    employer: 'Example Works',
    title: 'Engineer',
    period: { start: '2024', end: 'present' },
    location: null,
  });

// the draft of a change from another tab: new words in u1
const elsewhere = () =>
  draft(
    { revision: 6 },
    units().map((u) => (u.id === 'u1' ? { ...u, text: 'Other words', revision: 2 } : u)),
  );

describe('EditorPage', () => {
  afterEach(() => vi.useRealTimers());

  it('shows each line with its state, how many are approved, and markup as text', async () => {
    const data = draft();
    data.truth['u3'] = flagged(MARKUP);
    const { root, card, field, text } = await open(data);

    expect(text('[data-test="progress"]')).toBe('1 of 3 lines approved.');
    expect(text('[data-test="badge"]', card('u1'))).toBe('Approved');
    expect(text('[data-test="badge"]', card('u2'))).toBe('Ready');
    expect(text('[data-test="badge"]', card('u3'))).toBe('Needs a look');
    expect(text('[data-test="claim"]', card('u3'))).toContain(`No fact says ${MARKUP}`);
    expect(text('[data-test="cited"]', card('u1'))).toContain('Built the billing store in Go');
    expect(text('[data-test="cited"]', card('u3'))).toContain('has changed or is no longer used');
    expect(field('u3').value).toBe(`Set up ${MARKUP} alerts`);
    expect(root.querySelector('img[src="x"]')).toBeNull();
    // a quoted line is used word for word
    expect(field('u2').readOnly).toBe(true);
    expect(card('u2').textContent).toContain('Quoted as written');
    expect(field('u1').readOnly).toBe(false);
  });

  it.each([
    [{ start: null, end: '2026-12' }, 'Dec 2026'],
    [{ start: '2024-09', end: null }, 'Sep 2024'],
    [{ start: '2023', end: '2023' }, '2023'],
    [{ start: null, end: 'present' }, 'present'],
    [{ start: '2024-03', end: 'present' }, 'Mar 2024 to present'],
    [null, 'dates not stated'],
  ])('writes the period %o over an entry as %s, one date alone', async (dates, written) => {
    const data = draft();
    data.document.sections[0]!.entries[0]!.dates = dates;
    const { all, text } = await open(data);

    expect(text('h3 + .note', all('[data-test="entry"]')[0])).toBe(written);
  });

  it('lists the skills as rows with their state, and nothing to type over the record', async () => {
    const { root, all, card, text } = await open(withSkills(), SKILLS());

    expect(all('[data-test="skills"] > li')).toHaveLength(2);
    expect(card('s1').classList).toContain('compact');
    expect(card('s1').querySelector('textarea')).toBeNull();
    expect(card('s1').getAttribute('aria-label')).toBe('Skill Go');
    // the menu says which row it is for
    expect(card('s1').querySelector('app-row-menu summary')!.getAttribute('aria-label')).toBe(
      'More actions for skill Go',
    );
    expect(text('.name', card('s1'))).toBe('Go');
    expect(text('[data-test="badge"]', card('s1'))).toBe('Ready');
    expect(text('.name', card('s2'))).toBe(MARKUP);
    expect(text('[data-test="badge"]', card('s2'))).toBe('Not checked yet');
    expect(card('s2').querySelector('[data-test="approve"]')).toBeNull();
    // the reason, which is not always that no check ran
    expect(text('[data-test="problem"]', card('s2'))).toBe(
      'The second model has not checked this.',
    );
    expect(root.querySelector('img[src="x"]')).toBeNull();
  });

  it('keeps a skill’s move and remove in its menu, and approves it from its row', async () => {
    const { answer, card, click, all } = await open(withSkills(), SKILLS());
    const menu = () => card('s1').querySelector('app-row-menu')!;

    expect(menu().querySelector('details')!.open).toBe(false);
    expect(all('[data-test="up"], [data-test="down"], [data-test="remove"]', menu())).toHaveLength(
      3,
    );
    expect(menu().querySelector('[data-test="approve"]')).toBeNull();

    await click('down', card('s1'));
    await answer('POST', 'drafts/d1/units/s1/move', withSkills());
    await click('approve', card('s1'));
    const next = withSkills();
    next.truth['s1'] = truth({ approvedAt: '2026-01-04T00:00:00Z' });
    await answer('POST', 'drafts/d1/units/s1/approve', next);
    expect(document.activeElement).toBe(card('s1'));
    expect(card('s1').querySelector('[data-test="approve"]')).toBeNull();
  });

  it('opens a skill with a problem to the whole card, with its reason', async () => {
    const { card, text } = await open(withSkills(flagged(MARKUP)), SKILLS());

    expect(card('s2').classList).not.toContain('compact');
    expect(text('[data-test="claim"]', card('s2'))).toContain('No fact says');
    expect(card('s2').querySelector('textarea')!.value).toBe(MARKUP);
    expect(card('s2').querySelector('textarea')!.readOnly).toBe(true);
    expect(card('s2').querySelector('app-row-menu [data-test="remove"]')).not.toBeNull();
    expect(card('s2').querySelector('[data-test="back-fact"]')).not.toBeNull();
  });

  it('hides the lines while the preview is large', async () => {
    const { root, tick, answer, click } = await open();
    await tick(600);
    await answer('GET', 'drafts/d1/preview', {
      revision: 5,
      pages: ['<svg/>'],
      pageCount: 1,
      overflow: null,
    });
    const lines = root.querySelector<HTMLElement>('.columns > div')!;
    expect(lines.hidden).toBe(false);

    await click('larger');

    expect(lines.hidden).toBe(true);
    expect(root.querySelector('.columns')!.classList).toContain('large');
  });

  it('offers any work for a flag on a skill, which stands under no job', async () => {
    const { card } = await open(withSkills(flagged(MARKUP)), SKILLS());

    const offered = card('s2').querySelector('[data-test="claim"]')!.textContent;
    expect(offered).toContain('Built the billing store in Go');
    expect(offered).toContain('Taught a cooking class');
  });

  it.each([
    ['approve', 'drafts/d1/units/u1/approve', 'Nothing was approved'],
    ['approve-all', 'drafts/d1/approve-all', 'changed somewhere else'],
    ['remove', 'drafts/d1/units/u1/remove', 'changed somewhere else'],
    ['use-this', 'draft-suggestions/s1/accept', 'changed somewhere else'],
    ['leave-out', 'drafts/d1/entries/e1/remove', 'changed somewhere else'],
  ])('does not %s a line that changed while the click waited', async (action, path, said) => {
    const data = draft({
      suggestions: [
        {
          id: 's1',
          unitId: 'u1',
          madeForRevision: 1,
          text: 'New words',
          supportingFactRevisionIds: ['billing-r'],
          createdAt: '2026-01-03T00:00:00Z',
        },
      ],
    });
    data.truth['u1'] = truth();
    const { tick, answer, none, card, click, confirm, root, text } = await open(data, facts(), {
      ...STATUS,
      verify: { id: 'v1', status: 'running' },
    });
    // the read of a running check is on its way
    await tick(4_000);

    if (action === 'approve') {
      await click('approve', card('u1'));
    } else if (action === 'approve-all') {
      await click('approve-all');
    } else {
      await confirm(action, action === 'leave-out' ? root : card('u1'));
    }
    await answer('GET', 'applications/a1/draft', elsewhere());

    none('POST', path);
    expect(text('[data-test="notice"]')).toContain(said);
  });

  it('removes a line whose typed text is saved first', async () => {
    const { type, answer, card, confirm } = await open();
    await type('u1', 'Built a store');

    await confirm('remove', card('u1'));
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built a store'));

    await answer('POST', 'drafts/d1/units/u1/remove', draft());
    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });
  });

  it('starts no check after one was cancelled, though a line was changed while it ran', async () => {
    const { tick, type, answer, none, click } = await open(draft(), facts(), {
      ...STATUS,
      verify: { id: 'v1', status: 'running' },
    });
    await answer('GET', 'runs/v1', { id: 'v1', status: 'running', steps: [], awaiting: null });
    await type('u1', 'Built the store');
    await tick(800);
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built the store'));

    await click('cancel');
    await answer('POST', 'runs/v1/cancel', {});
    await answer('GET', 'runs/v1', { id: 'v1', status: 'cancelled', steps: [], awaiting: null });
    await answer('GET', 'applications/a1/draft-status', {
      ...STATUS,
      verify: { id: 'v1', status: 'cancelled' },
    });
    await answer('GET', 'facts', facts());
    await answer('GET', 'applications/a1/draft', saved('u1', 'Built the store'));

    none('POST', 'drafts/d1/verify');
  });

  // Answers what a cancelled check brings, with the draft as it is then. What was on its way is answered by
  // `before`, as the draft is read after it.
  const endCancelled = async (
    { answer, click }: Awaited<ReturnType<typeof open>>,
    then = draft(),
    before = async () => {},
  ) => {
    await click('cancel');
    await answer('POST', 'runs/v1/cancel', {});
    await answer('GET', 'runs/v1', { id: 'v1', status: 'cancelled', steps: [], awaiting: null });
    await answer('GET', 'applications/a1/draft-status', {
      ...STATUS,
      verify: { id: 'v1', status: 'cancelled' },
    });
    await answer('GET', 'facts', facts());
    await before();
    await answer('GET', 'applications/a1/draft', then);
  };
  const running = async () => {
    const page = await open(draft(), facts(), {
      ...STATUS,
      verify: { id: 'v1', status: 'running' },
    });
    await page.answer('GET', 'runs/v1', {
      id: 'v1',
      status: 'running',
      steps: [],
      awaiting: null,
    });
    return page;
  };

  it.each(['waits to be saved', 'is being saved'])(
    'starts no check for a text that %s while one is cancelled, but one for what is typed later',
    async (when) => {
      const page = await running();
      const { tick, type, answer, none } = page;
      await type('u1', 'Built the store');
      if (when === 'is being saved') {
        await tick(800);
      } else {
        // the cancel takes the focus from the field, which sends the text at once
        none('PATCH', 'drafts/d1/units/u1');
      }
      await endCancelled(page, draft(), async () => {
        await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built the store'));
      });
      none('POST', 'drafts/d1/verify');

      await type('u1', 'Built the billing store');
      await tick(800);
      await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built the billing store', 3));
      await answer('POST', 'drafts/d1/verify', { runId: 'v2' });
    },
  );

  it('starts no check for a line that is added while one is cancelled', async () => {
    const page = await running();
    const { click, answer, none, card } = page;
    await click('add-line');
    const added = draft({ revision: 6 });
    added.truth['u1'] = unchecked();
    await endCancelled(page, added, async () => {
      await answer('POST', 'drafts/d1/entries/e1/units', added);
    });

    expect(card('u1')).not.toBeNull();
    none('POST', 'drafts/d1/verify');
  });

  it('checks a text that the user saves over another’s after a cancel', async () => {
    const page = await running();
    const { tick, type, answer, click, card, none } = page;
    await type('u1', 'My words');
    await tick(800);
    await answer('PATCH', 'drafts/d1/units/u1', { message: 'This text was changed' }, 409);
    await answer('GET', 'applications/a1/draft', saved('u1', 'Their words', 7));
    await endCancelled(page, saved('u1', 'Their words', 7));
    none('POST', 'drafts/d1/verify');

    await click('save-mine', card('u1'));
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'My words', 8));

    await answer('POST', 'drafts/d1/verify', { runId: 'v2' });
  });

  it.each([
    ['is taken back', `Set up ${MARKUP} alerts`],
    ['is emptied', ''],
    ['is refused', 'Set up the alerts'],
  ])('checks a saved line although the last typed text %s', async (how, last) => {
    const { tick, type, sent, answer } = await open();
    await type('u1', 'Built the store');
    await tick(800);
    const first = sent('PATCH', 'drafts/d1/units/u1');
    await type('u3', 'Set up');
    await type('u3', last);

    first.flush(saved('u1', 'Built the store'));
    await tick();
    await tick(800);
    if (how === 'is refused') {
      await answer('PATCH', 'drafts/d1/units/u3', { message: 'no' }, 500);
    }

    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });
  });

  it('names each entry whose heading differs, and offers to write only what can be', async () => {
    const differs = [
      {
        code: 'name_mismatch' as const,
        severity: 'error' as const,
        quote: null,
        message: 'The title differs.',
      },
    ];
    const { all, text } = await open(
      draft({ headingChecks: { e1: differs, e2: differs } }),
      facts([employment('e2')]),
    );

    const items = all('[data-test="heading"]').map((item) =>
      item.textContent!.replace(/\s+/g, ' '),
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toContain('Engineer, Example Works: The title differs.');
    expect(items[0]).toContain('Leave it out below');
    expect(items[1]).toContain('Student, Example Works: The title differs.');
    expect(items[1]).not.toContain('Leave it out below');
    expect(text('[data-test="headings"]')).toContain('Write the headings again');
  });

  it('offers no new headings when no fact of those entries is in use', async () => {
    const data = draft({
      headingChecks: {
        e1: [{ code: 'name_mismatch', severity: 'error', quote: null, message: 'It differs.' }],
      },
    });
    const { root } = await open(data);

    expect(root.querySelector('[data-test="headings"]')).not.toBeNull();
    expect(root.querySelector('[data-test="refresh-headings"]')).toBeNull();
  });

  it('offers to take back no entry whose fact is no longer in use', async () => {
    const data = draft();
    data.document.removedEntries = ['billing', 'gone'];
    const record = facts();
    record.facts[0] = { ...record.facts[0]!, status: 'retired' };
    const { all, text } = await open(data, record);

    expect(all('[data-test="take-back"]')).toEqual([]);
    expect(text('[data-test="left-out"]')).toContain('no longer in your record');
  });

  it('saves a text once typing stops, and keeps what was typed while it was saved', async () => {
    const { tick, type, sent, answer, none, field } = await open();

    await type('u1', 'Built a billing ');
    await tick(500);
    none('PATCH', 'drafts/d1/units/u1');
    await tick(300);
    const request = sent('PATCH', 'drafts/d1/units/u1');
    expect(request.request.body).toEqual({
      expectedRevision: 1,
      text: 'Built a billing ',
      supportingFactRevisionIds: ['billing-r'],
    });

    await type('u1', 'Built a billing store');
    request.flush(saved('u1', 'Built a billing'));
    await tick();
    expect(field('u1').value).toBe('Built a billing store');

    await tick(800);
    const second = await answer(
      'PATCH',
      'drafts/d1/units/u1',
      saved('u1', 'Built a billing store', 3),
    );
    expect(second['expectedRevision']).toBe(2);
    expect(field('u1').value).toBe('Built a billing store');
  });

  it('leaves a field alone when the saved text differs by its spaces only', async () => {
    const { tick, type, answer, field } = await open();

    await type('u1', 'Built a billing ');
    await tick(800);
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built a billing'));

    expect(field('u1').value).toBe('Built a billing ');
  });

  it('keeps the typed text after a conflict, and overwrites only when told to', async () => {
    const { tick, type, answer, none, card, field, click, text } = await open();
    await type('u1', 'My words');
    await tick(800);

    await answer('PATCH', 'drafts/d1/units/u1', { message: 'This text was changed' }, 409);
    await answer('GET', 'applications/a1/draft', saved('u1', 'Their words', 7));

    expect(field('u1').value).toBe('My words');
    expect(text('[data-test="conflict"]', card('u1'))).toContain('Their words');
    await type('u1', 'My own words');
    field('u1').dispatchEvent(new Event('blur'));
    await tick(5_000);
    none('PATCH', 'drafts/d1/units/u1');

    await click('save-mine', card('u1'));
    const body = await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'My own words', 8));
    expect(body).toMatchObject({ expectedRevision: 7, text: 'My own words' });
    expect(card('u1').querySelector('[data-test="conflict"]')).toBeNull();
  });

  it('says how a save stands in the margin, where it moves nothing below the line', async () => {
    const { tick, type, card, text } = await open();

    await type('u1', 'Built a store');
    await tick(800);

    // among the boxes and the facts under the text, it would take a line of its own and give it back
    expect(text('.mark [data-test="save-state"]', card('u1'))).toBe('Saving…');
    expect(card('u1').querySelector('.body [data-test="save-state"]')).toBeNull();
  });

  it('does not save an empty line, and says why', async () => {
    const { tick, type, none, card, field, text } = await open();

    await type('u1', '   ');
    await tick(800);

    none('PATCH', 'drafts/d1/units/u1');
    expect(text('[data-test="save-state"]', card('u1'))).toContain('can’t be empty');
    expect(field('u1').value).toBe('   ');
  });

  it('waits for a pending save before it approves, and approves no unchecked text', async () => {
    const { type, answer, none, card, click, text } = await open();
    await type('u3', 'Set up the alerts');

    await click('approve', card('u3'));
    none('POST', 'drafts/d1/units/u3/approve');
    await answer('PATCH', 'drafts/d1/units/u3', saved('u3', 'Set up the alerts'));

    none('POST', 'drafts/d1/units/u3/approve');
    expect(text('[data-test="notice"]')).toContain('checked again');
    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });
  });

  it('keeps the field focused while a button is pressed, so that no save moves it away', async () => {
    const { card, field } = await open();
    const press = () => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      card('u2').querySelector('[data-test="approve"]')!.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(press()).toBe(false);
    field('u1').focus();
    expect(press()).toBe(true);
  });

  it('approves a line at its revision and keeps the focus on it', async () => {
    const { answer, card, click, text } = await open();

    await click('approve', card('u2'));
    const next = draft();
    next.truth['u2'] = truth({ approvedAt: '2026-01-04T00:00:00Z' });
    const body = await answer('POST', 'drafts/d1/units/u2/approve', next);

    expect(body).toEqual({ expectedRevision: 1 });
    expect(text('[data-test="progress"]')).toBe('2 of 3 lines approved.');
    expect(card('u2').querySelector('[data-test="approve"]')).toBeNull();
    expect(document.activeElement).toBe(card('u2'));
  });

  it('sends quick approvals one after another, and each click once', async () => {
    const data = draft();
    data.truth['u1'] = truth();
    const { answer, sent, none, card, click, tick } = await open(data);

    await click('approve', card('u1'));
    await click('approve', card('u1'));
    await click('approve', card('u2'));

    const first = sent('POST', 'drafts/d1/units/u1/approve');
    none('POST', 'drafts/d1/units/u2/approve');
    first.flush(draft());
    await tick();
    await answer('POST', 'drafts/d1/units/u2/approve', draft());
    none('POST', 'drafts/d1/units/u1/approve');
  });

  it('adds a line once when its button is clicked twice', async () => {
    const { answer, root, none, click } = await open();
    const first = root.querySelector('[data-test="entry"]')!;

    await click('add-line', first);
    await click('add-line', first);

    await answer('POST', 'drafts/d1/entries/e1/units', draft());
    none('POST', 'drafts/d1/entries/e1/units');
  });

  it('drops a text in conflict that the server already holds', async () => {
    const { tick, type, answer, card } = await open();
    await type('u1', 'The same words');
    await tick(800);

    // saved by a request whose answer was lost
    await answer('PATCH', 'drafts/d1/units/u1', { message: 'This text was changed' }, 409);
    await answer('GET', 'applications/a1/draft', saved('u1', 'The same words'));

    expect(card('u1').querySelector('[data-test="conflict"]')).toBeNull();
  });

  it('keeps the focus on the page after a check is cancelled', async () => {
    const { answer, click, text, root } = await open(draft(), facts(), {
      ...STATUS,
      verify: { id: 'v1', status: 'running' },
    });
    await answer('GET', 'runs/v1', { id: 'v1', status: 'running', steps: [], awaiting: null });

    await click('cancel');
    await answer('POST', 'runs/v1/cancel', {});
    await answer('GET', 'runs/v1', { id: 'v1', status: 'cancelled', steps: [], awaiting: null });
    await answer('GET', 'applications/a1/draft-status', {
      ...STATUS,
      verify: { id: 'v1', status: 'cancelled' },
    });
    await answer('GET', 'facts', facts());
    await answer('GET', 'applications/a1/draft', draft());

    expect(text('[data-test="notice"]')).toBe('Cancelled.');
    expect(document.activeElement).toBe(root.querySelector('[data-test="notice"]'));
  });

  it('approves every line without problems, and says when the draft was changed', async () => {
    const { answer, click, text } = await open();

    await click('approve-all');
    const body = await answer(
      'POST',
      'drafts/d1/approve-all',
      { message: 'The draft was changed since you opened it' },
      409,
    );
    expect(body).toEqual({ expectedRevision: 5 });
    await answer('GET', 'applications/a1/draft', draft({ revision: 6 }));

    expect(text('[data-test="action-error"]')).toContain('was changed');
    await click('approve-all');
    expect((await answer('POST', 'drafts/d1/approve-all', draft()))['expectedRevision']).toBe(6);
  });

  it('starts one check after edits have settled, and none while one is open', async () => {
    const { tick, type, answer, none, card, text } = await open();
    await type('u1', 'Built the store');
    await type('u3', 'Set up the alerts');
    await tick(800);
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built the store'));
    none('POST', 'drafts/d1/verify');
    const both = saved('u3', 'Set up the alerts');
    both.truth['u1'] = unchecked();
    await answer('PATCH', 'drafts/d1/units/u3', both);

    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });
    expect(text('[data-test="badge"]', card('u1'))).toBe('Checking');

    await type('u1', 'Built the billing store');
    await tick(800);
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built the billing store', 3));
    none('POST', 'drafts/d1/verify');
  });

  it('offers to check lines that have no check, and shows what the check asks', async () => {
    const data = draft();
    data.truth['u2'] = unchecked();
    const { root, tick, answer, answerModels, none, card, click, text } = await open(data);
    expect(text('[data-test="badge"]', card('u2'))).toBe('Not checked yet');
    none('POST', 'drafts/d1/verify');

    await click('check');
    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });
    await answer('GET', 'runs/v1', {
      id: 'v1',
      status: 'awaiting_user',
      steps: [],
      awaiting: {
        kind: 'external_fallback_approval',
        fromModelConfigId: 'm1',
        toModelConfigId: 'm1',
        toModelConfigRevisionId: 'rev',
        preview: { prompt: 'the lines' },
      },
    });
    await answerModels();
    expect(root.querySelector('[data-test="preview-prompt"]')?.textContent).toBe('the lines');

    // the results come one line at a time
    await tick(4_000);
    await answer('GET', 'applications/a1/draft', draft());
    expect(text('[data-test="badge"]', card('u2'))).toBe('Ready');
  });

  it('offers no check for a line that none can read, as its fact is not in use', async () => {
    const data = draft();
    data.truth['u3'] = unchecked();
    data.truth['u3'].problems.push({
      code: 'evidence_invalid',
      quote: null,
      message: 'A supporting fact is not approved or in use.',
    });
    const { root } = await open(data);

    expect(root.querySelector('[data-test="check"]')).toBeNull();
  });

  it('sends no line to be checked before it has said which model reads it', async () => {
    const data = draft();
    data.truth['u2'] = unchecked();
    const { root, answerModels, none, type, tick, answer } = await open(
      data,
      facts(),
      STATUS,
      false,
    );
    const button = () => root.querySelector<HTMLButtonElement>('[data-test="check"]')!;
    expect(button().disabled).toBe(true);
    // nor by itself after an edit
    await type('u1', 'Built the store');
    await tick(800);
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built the store'));
    none('POST', 'drafts/d1/verify');

    await answerModels();

    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });
    expect(button()).toBeNull();
  });

  it('checks the lines though no model is set to write them', async () => {
    const data = draft();
    data.truth['u2'] = unchecked();
    const { root, answerModels } = await open(data, facts(), STATUS, false);

    await answerModels(['truth_check']);

    expect(root.querySelector<HTMLButtonElement>('[data-test="check"]')!.disabled).toBe(false);
  });

  it('follows a check that started while the draft was read again', async () => {
    const { tick, type, sent, answer, card, text } = await open(draft(), facts(), {
      ...STATUS,
      verify: { id: 'v1', status: 'running' },
    });
    await answer('GET', 'runs/v1', { id: 'v1', status: 'running', steps: [], awaiting: null });
    await type('u1', 'Built the store');
    await tick(800);
    const save = sent('PATCH', 'drafts/d1/units/u1');
    await tick(700);
    await answer('GET', 'runs/v1', { id: 'v1', status: 'succeeded', steps: [], awaiting: null });
    await answer('GET', 'applications/a1/draft-status', {
      ...STATUS,
      verify: { id: 'v1', status: 'succeeded' },
    });
    await answer('GET', 'facts', facts());

    // the save ends first, and the check that follows it is named before the draft is read
    save.flush(saved('u1', 'Built the store'));
    await tick();
    await answer('POST', 'drafts/d1/verify', { runId: 'v2' });
    await answer('GET', 'applications/a1/draft', saved('u1', 'Built the store'));

    await answer('GET', 'runs/v2', { id: 'v2', status: 'running', steps: [], awaiting: null });
    expect(text('[data-test="badge"]', card('u1'))).toBe('Checking');
  });

  it('offers nothing of a fact that starts after this month', async () => {
    const later = employment('e1');
    Object.assign(later.current!.payload, { period: { start: '2999-01', end: 'present' } });
    const coming = fact('coming', {
      kind: 'accomplishment',
      schemaVersion: 1,
      text: 'Will lead the team',
      use: 'free',
      action: null,
      object: null,
      method: null,
      context: null,
      skills: [],
      period: { start: '2999', end: null },
      metrics: [],
    });
    const data = draft({
      headingChecks: {
        e1: [{ code: 'name_mismatch', severity: 'error', quote: null, message: 'It differs.' }],
      },
    });
    data.document.removedEntries = ['e1'];
    const { root, all } = await open(data, facts([later, coming]));

    expect(root.querySelector('[data-test="refresh-headings"]')).toBeNull();
    expect(all('[data-test="take-back"]')).toEqual([]);
    expect(all('[data-test="unused"]').map((e) => e.textContent)).not.toContainEqual(
      expect.stringContaining('Will lead the team'),
    );
  });

  it('moves a line by one from where it stands when the request is sent', async () => {
    const { answer, card, click, confirm, tick, sent } = await open();

    await confirm('remove', card('u1'));
    const removal = sent('POST', 'drafts/d1/units/u1/remove');
    await click('up', card('u3'));
    removal.flush(draft({ revision: 6 }, units().slice(1)));
    await tick();

    const body = await answer('POST', 'drafts/d1/units/u3/move', draft());
    expect(body).toEqual({ expectedRevision: 6, position: 0 });
  });

  it('reads the draft again when what was clicked is gone', async () => {
    const { answer, card, click, text } = await open();

    await click('approve', card('u2'));
    await answer('POST', 'drafts/d1/units/u2/approve', { message: 'No text u2' }, 404);
    await answer('GET', 'applications/a1/draft', draft({ revision: 6 }, units().slice(0, 1)));

    expect(card('u2')).toBeNull();
    expect(text('[data-test="action-error"]')).toContain('No text u2');
  });

  it('shows why a check failed, with a way to the task settings', async () => {
    const { root, answer, text } = await open(draft(), facts(), {
      ...STATUS,
      verify: { id: 'v1', status: 'failed' },
    });
    await answer('GET', 'runs/v1', {
      id: 'v1',
      status: 'failed',
      awaiting: null,
      steps: [{ error: 'No model is set for truth_check' }],
    });
    expect(text('[data-test="run-state"]')).toContain('No model is set for truth_check');
    expect(root.querySelector('[data-test="check-failed"] a')?.getAttribute('href')).toBe(
      '/settings/tasks',
    );
  });

  it('offers for a flag only the cited facts and the work of the same job', async () => {
    const data = draft();
    data.truth['u1'] = flagged('in Go');
    const { answer, card, all, click } = await open(data);
    const claim = card('u1').querySelector('[data-test="claim"]')!;

    const offered = all('[data-test="backing"]', claim).map((e) => e.textContent!);
    // a quote-only line is used on its own, so it backs no other line
    expect(offered).toHaveLength(2);
    expect(offered[0]).toContain('Built the billing store in Go');
    expect(offered[1]).toContain('Set up the alerts');

    await click('back-result', claim);
    const body = await answer('POST', 'drafts/d1/units/u1/clear-flag', draft());
    expect(body).toEqual({
      expectedRevision: 1,
      claim: 0,
      claimText: 'in Go',
      factRevisionId: 'billing-r',
      metricId: 'm1',
    });
  });

  it('offers for a flag on a quote-only line the facts that it cites, and no other', async () => {
    const data = draft();
    data.truth['u2'] = flagged('delivery routes');
    const { card, all } = await open(data);

    const offered = all('[data-test="backing"]', card('u2')).map((e) => e.textContent!);
    expect(offered).toHaveLength(1);
    expect(offered[0]).toContain('Planned the delivery routes');
  });

  it.each(['quote_changed', 'evidence_invalid'] as const)(
    'offers no fact for a flag on a line with %s, which no further fact mends',
    async (code) => {
      const data = draft();
      data.truth['u1'] = flagged('in Go');
      data.checks['u1'] = [{ code, severity: 'error', quote: null, message: 'It does not hold.' }];
      const { card, all, text } = await open(data);

      expect(all('[data-test="backing"]', card('u1'))).toEqual([]);
      expect(text('[data-test="claim"]', card('u1'))).toContain(
        'No fact of this entry can clear it',
      );
    },
  );

  it('reads the facts again after a refused change, and keeps them over an older read', async () => {
    const data = draft();
    data.truth['u1'] = flagged('in Go');
    const { http, answer, card, all, click, tick } = await open(data, facts(), {
      ...STATUS,
      verify: { id: 'v1', status: 'running' },
    });
    const offered = () => all('[data-test="backing"]', card('u1'));
    // the run ends, which loads the page's state again
    await answer('GET', 'runs/v1', { id: 'v1', status: 'succeeded', steps: [], awaiting: null });
    const [older] = http.match('/api/facts');
    await answer('GET', 'applications/a1/draft-status', STATUS);

    await click('back-fact', card('u1'));
    const without = facts();
    without.facts = without.facts.filter(({ id }) => id !== 'alerts');
    const message = 'Only an approved fact that is in use can clear a flag';
    await answer('POST', 'drafts/d1/units/u1/clear-flag', { message }, 422);
    await answer('GET', 'facts', without);
    await answer('GET', 'applications/a1/draft', data);
    older!.flush(facts());
    await tick();
    await answer('GET', 'applications/a1/draft', data);

    expect(offered()).toHaveLength(1);
  });

  it('offers no new resume while the load after tailoring has failed', async () => {
    const { root, answer, load, answerModels, tick } = await open(draft(), facts(), {
      draftId: null,
      tailor: { id: 't1', status: 'running' },
      verify: null,
    });
    await answer('GET', 'runs/t1', { id: 't1', status: 'succeeded', steps: [], awaiting: null });
    await answer('GET', 'applications/a1/draft-status', { message: 'down' }, 500);
    await answer('GET', 'facts', facts());

    expect(root.querySelector('[data-test="tailor"]')).toBeNull();

    root.querySelector<HTMLButtonElement>('[role="alert"] + button')!.click();
    await tick();
    await load(STATUS, facts());
    await answer('GET', 'applications/a1/draft', draft());
    await answerModels();
    expect(root.querySelectorAll('[data-test="unit"]')).toHaveLength(3);
  });

  it('shows both texts of each suggestion, and asks before it replaces the line', async () => {
    const suggestion = (id: string, text: string) => ({
      id,
      unitId: 'u1',
      madeForRevision: 1,
      text,
      supportingFactRevisionIds: ['billing-r'],
      createdAt: '2026-01-03T00:00:00Z',
    });
    const data = draft({ suggestions: [suggestion('s1', 'First'), suggestion('s2', 'Second')] });
    const { answer, card, all, click, confirm } = await open(data);
    expect(all('[data-test="suggestion"]', card('u1')).map((e) => e.textContent)).toEqual([
      expect.stringContaining('First'),
      expect.stringContaining('Second'),
    ]);

    await click('keep-mine', card('u1'), 1);
    await answer('POST', 'draft-suggestions/s2/discard', data);
    await confirm('use-this', card('u1'));
    const body = await answer('POST', 'draft-suggestions/s1/accept', saved('u1', 'First'));
    expect(body).toEqual({ expectedRevision: 1 });
  });

  it('inserts an allowed wording of a result where the cursor is', async () => {
    const { tick, answer, card, field, click } = await open();
    field('u1').focus();
    field('u1').setSelectionRange(field('u1').value.length, field('u1').value.length);

    await click('insert', card('u1'));
    expect(field('u1').value).toBe('Built the billing store in Go serving 40 teams');
    await tick(800);
    const body = await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'x'));
    expect(body['text']).toBe('Built the billing store in Go serving 40 teams');
  });

  it('adds a line from a fact of the entry that no line uses yet', async () => {
    const extra = facts([fact('reports', { ...facts().facts[2]!.current!.payload })]);
    const { answer, root, all, click } = await open(draft(), extra);
    const first = root.querySelector('[data-test="entry"]')!;

    // the cited alerts fact was revised since the line that rests on it, so it is offered again
    const offered = all('[data-test="unused"]', first).map((e) => e.textContent!);
    expect(offered).toHaveLength(2);
    await click('add-line', first);
    const body = await answer('POST', 'drafts/d1/entries/e1/units', draft());
    expect(body).toEqual({
      expectedRevision: 5,
      kind: 'bullet',
      text: 'Set up the alerts',
      supportingFactRevisionIds: ['alerts-r'],
    });
  });

  it('moves and removes lines, and leaves an entry out and takes it back', async () => {
    const { answer, root, card, click, confirm, text } = await open();

    await click('up', card('u2'));
    expect(await answer('POST', 'drafts/d1/units/u2/move', draft())).toEqual({
      expectedRevision: 5,
      position: 0,
    });
    await click('down', card('u2'));
    expect((await answer('POST', 'drafts/d1/units/u2/move', draft()))['position']).toBe(2);
    await confirm('remove', card('u2'));
    await answer('POST', 'drafts/d1/units/u2/remove', draft());

    await confirm('leave-out', root.querySelector('[data-test="entry"]')!);
    const without = draft();
    without.document.sections[0]!.entries = [];
    without.document.removedEntries = ['billing'];
    await answer('POST', 'drafts/d1/entries/e1/remove', without);
    expect(text('[data-test="left-out"]')).toContain('Built the billing store in Go');
    await click('take-back');
    await answer('POST', 'drafts/d1/entries/billing/restore', draft());
  });

  it('orders sections past empty ones, sets the page target and writes headings again', async () => {
    const data = draft({
      headingChecks: {
        e1: [
          { code: 'name_mismatch', severity: 'error', quote: null, message: 'The title differs.' },
        ],
      },
    });
    const { root, tick, answer, all, click, text } = await open(data, facts([employment('e1')]));

    const sections = all('[data-test="section"]');
    expect(sections.map((s) => s.querySelector('h2')!.textContent!.trim())).toEqual([
      'Work experience',
      'Education',
      'Skills',
    ]);
    await click('section-down', sections[0]);
    expect((await answer('PUT', 'drafts/d1/section-order', data))['sectionIds']).toEqual([
      'education',
      'projects',
      'work',
      'skills',
    ]);

    const two = root.querySelector<HTMLInputElement>('input[name="pages"][value="2"]')!;
    two.click();
    await tick();
    expect(await answer('PUT', 'drafts/d1/page-target', data)).toEqual({
      expectedRevision: 5,
      pageTarget: 2,
    });

    expect(text('[data-test="headings"]')).toContain('The title differs.');
    await click('refresh-headings');
    await answer('POST', 'drafts/d1/refresh-headings', draft());
    expect(root.querySelector('[data-test="headings"]')).toBeNull();
  });

  it('asks before it tailors again, and locks the lines while it is written', async () => {
    const { answer, answerModels, confirm, field, text } = await open();

    await confirm('tailor-again');
    await answer('POST', 'applications/a1/tailor', { runId: 't2' });

    expect(field('u1').readOnly).toBe(true);
    await answer('GET', 'runs/t2', { id: 't2', status: 'running', steps: [], awaiting: null });
    await answerModels();
    expect(text('[data-test="run-state"]')).toContain('Working on it');
  });

  it('notes when the model that wrote the lines also checked them', async () => {
    const data = draft();
    data.truth['u1'] = truth({ sameModelAsWriter: true });
    const { root } = await open(data);

    expect(root.querySelector('[data-test="same-model"] a')?.getAttribute('href')).toBe(
      '/settings/tasks',
    );
  });

  it('says why there is no resume without an approved fact, with a way to the record', async () => {
    const { root, answer, click, text } = await open(draft(), facts(), {
      draftId: null,
      tailor: null,
      verify: null,
    });

    await click('tailor');
    await answer('POST', 'applications/a1/tailor', { message: 'Approve some facts first' }, 409);

    expect(text('[role="alert"]')).toContain('Approve some facts first');
    expect(root.querySelector('a[href="/facts"]')).not.toBeNull();
  });

  it('shows the resume when the run that writes it ends', async () => {
    const { root, answer, load, answerModels, text } = await open(draft(), facts(), {
      draftId: null,
      tailor: { id: 't1', status: 'running' },
      verify: null,
    });
    await answer('GET', 'runs/t1', { id: 't1', status: 'succeeded', steps: [], awaiting: null });
    // the draft is there and not yet read: a second run would be paid for
    expect(root.querySelector('app-tailor-start')).toBeNull();
    await load(STATUS, facts());
    await answer('GET', 'applications/a1/draft', draft());
    await answerModels();

    expect(text('[data-test="progress"]')).toBe('1 of 3 lines approved.');
  });

  it('saves a pending text before the page is left', async () => {
    const { type, answer } = await open();
    await type('u1', 'Left at once');

    const left = TestBed.inject(Router).navigateByUrl('/applications');
    await vi.advanceTimersByTimeAsync(0);
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Left at once'));
    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });

    expect(await left).toBe(true);
  });

  it('asks before it leaves with a text that could not be saved', async () => {
    const { type, answer } = await open();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await type('u1', 'Not saved');

    const left = TestBed.inject(Router).navigateByUrl('/applications');
    await vi.advanceTimersByTimeAsync(0);
    await answer('PATCH', 'drafts/d1/units/u1', { message: 'no' }, 500);

    expect(await left).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('sends nothing again once the user has agreed to lose the text', async () => {
    const { type, answer, none } = await open();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await type('u1', 'Not saved');

    const left = TestBed.inject(Router).navigateByUrl('/applications');
    await vi.advanceTimersByTimeAsync(0);
    await answer('PATCH', 'drafts/d1/units/u1', { message: 'no' }, 500);

    expect(await left).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    none('PATCH', 'drafts/d1/units/u1');
    none('POST', 'drafts/d1/verify');
  });

  it('starts a check though a typed line was removed before its text was saved', async () => {
    const { tick, type, answer, text } = await open();
    await type('u3', 'Set up the alerts');
    await tick(400);
    await type('u1', 'Built the store');
    await tick(400);
    // removed in another tab
    const without = draft({ revision: 6 }, units().slice(1));
    without.truth['u3'] = unchecked();
    await answer('PATCH', 'drafts/d1/units/u3', without);
    await tick(400);

    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });
    expect(text('[role="alert"]')).toContain('Built the store');
  });

  it('puts move and remove of a line in its menu, and leaves Approve beside it', async () => {
    const { card, all } = await open();
    const inMenu = (id: string) =>
      all<HTMLButtonElement>('app-row-menu button', card(id)).map((b) => [
        b.textContent!.trim(),
        b.disabled,
      ]);

    expect(card('u1').querySelector('app-row-menu summary')!.getAttribute('aria-label')).toBe(
      'More actions for line 1 of Engineer',
    );
    expect(inMenu('u1')).toEqual([
      ['Move up', true],
      ['Move down', false],
      ['Remove', false],
    ]);
    expect(inMenu('u3')).toEqual([
      ['Move up', false],
      ['Move down', true],
      ['Remove', false],
    ]);
    expect(card('u2').querySelector('[data-test="approve"]')).not.toBeNull();
    expect(card('u2').querySelector('app-row-menu [data-test="approve"]')).toBeNull();
  });

  it('puts what is rare for a section, an entry and the resume in their menus', async () => {
    const { all, root } = await open();
    const menus = (selector: string, within: Element) =>
      all(`app-row-menu ${selector}`, within).length;

    const work = all('[data-test="section"]')[0]!;
    const header = work.querySelector('header')!;
    expect(header.querySelector('app-row-menu summary')!.getAttribute('aria-label')).toBe(
      'More actions for Work experience',
    );
    expect(menus('[data-test="section-up"], app-row-menu [data-test="section-down"]', header)).toBe(
      2,
    );
    const entry = work.querySelector('[data-test="entry"]')!;
    expect(menus('[data-test="leave-out"]', entry)).toBe(1);
    expect(entry.querySelector('[data-test="leave-out"]')!.textContent).toContain('Leave out');
    // nothing to leave out of the skills
    const skills = all('[data-test="section"]').at(-1)!;
    expect(skills.querySelector('[data-test="entry"] app-row-menu')).toBeNull();
    expect(menus('[data-test="tailor-again"]', root)).toBe(1);
  });

  it.each([
    ['a line can be approved', ['ready', 'ready'], [true, false]],
    ['every line is approved', ['approved', 'approved'], [false, true]],
    ['every open line has a problem', ['flagged', 'approved'], [false, false]],
  ])('fills the button of the next step where %s', async (_, states, filled) => {
    const data = draft();
    const made = {
      ready: () => truth(),
      approved: () => truth({ approvedAt: '2026-01-03T00:00:00Z' }),
      flagged: () => flagged('in Go'),
    };
    data.truth['u2'] = made[states[0] as keyof typeof made]();
    data.truth['u3'] = made[states[1] as keyof typeof made]();
    const { root } = await open(data);

    expect(
      ['approve-all', 'finalize'].map((name) =>
        root.querySelector(`[data-test="${name}"]`)!.classList.contains('primary'),
      ),
    ).toEqual(filled);
  });

  // as a browser does it: what is clicked has the focus
  const press = async (page: Awaited<ReturnType<typeof open>>, element: HTMLElement) => {
    element.focus();
    element.click();
    await page.tick();
  };
  const moved = (order: number[], revision: number) =>
    draft(
      { revision },
      order.map((at) => units()[at]!),
    );

  it('keeps a line’s menu open and the focus on its button while it moves several places', async () => {
    const page = await open();
    const { card, answer } = page;
    const menu = () => card('u1').querySelector<HTMLDetailsElement>('app-row-menu details')!;
    const button = (name: string) =>
      card('u1').querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!;
    const order = () => page.all('[data-test="unit"]').map(({ id }) => id);
    await press(page, menu().querySelector<HTMLElement>('summary')!);

    await press(page, button('down'));
    await answer('POST', 'drafts/d1/units/u1/move', moved([1, 0, 2], 6));
    expect(order()).toEqual(['unit-u2', 'unit-u1', 'unit-u3']);
    expect(menu().open).toBe(true);
    expect(document.activeElement).toBe(button('down'));

    // at the end the button goes off, and the other direction takes the focus
    await press(page, button('down'));
    await answer('POST', 'drafts/d1/units/u1/move', moved([1, 2, 0], 7));
    expect(order()).toEqual(['unit-u2', 'unit-u3', 'unit-u1']);
    expect(button('down').disabled).toBe(true);
    expect(menu().open).toBe(true);
    expect(document.activeElement).toBe(button('up'));

    await press(page, button('up'));
    await answer('POST', 'drafts/d1/units/u1/move', moved([1, 0, 2], 8));
    expect(order()).toEqual(['unit-u2', 'unit-u1', 'unit-u3']);
    expect(menu().open).toBe(true);
    expect(document.activeElement).toBe(button('up'));
  });

  it('keeps a section’s menu open and the focus on its button while it moves several places', async () => {
    const page = await open();
    const { all, answer } = page;
    const headings = () => all('[data-test="section"] h2').map((h) => h.textContent!.trim());
    const work = () =>
      all('[data-test="section"]').find((s) =>
        s.querySelector('h2')!.textContent!.includes('Work'),
      )!;
    const menu = () => work().querySelector<HTMLDetailsElement>('header app-row-menu details')!;
    const button = (name: string) =>
      work().querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!;
    const ordered = (ids: string[], revision: number) => {
      const next = draft({ revision });
      next.document.sections = ids.map((id) => next.document.sections.find((s) => s.id === id)!);
      return next;
    };
    await press(page, menu().querySelector<HTMLElement>('summary')!);

    await press(page, button('section-down'));
    await answer(
      'PUT',
      'drafts/d1/section-order',
      ordered(['education', 'projects', 'work', 'skills'], 6),
    );
    expect(headings()).toEqual(['Education', 'Work experience', 'Skills']);
    expect(menu().open).toBe(true);
    expect(document.activeElement).toBe(button('section-down'));

    await press(page, button('section-down'));
    await answer(
      'PUT',
      'drafts/d1/section-order',
      ordered(['education', 'projects', 'skills', 'work'], 7),
    );
    expect(headings()).toEqual(['Education', 'Skills', 'Work experience']);
    expect(menu().open).toBe(true);
    expect(document.activeElement).toBe(button('section-up'));
  });

  it('keeps the focus where the user took it while a move was on its way', async () => {
    const page = await open();
    const { card, field, answer } = page;
    await press(page, card('u1').querySelector('app-row-menu summary')!);
    await press(page, card('u1').querySelector<HTMLElement>('[data-test="down"]')!);

    field('u3').focus();
    await page.tick();
    await answer('POST', 'drafts/d1/units/u1/move', moved([1, 0, 2], 6));

    expect(card('u1').querySelector<HTMLDetailsElement>('app-row-menu details')!.open).toBe(false);
    expect(document.activeElement).toBe(field('u3'));
  });

  it('moves no focus for a line that is gone by the time its move is answered', async () => {
    const page = await open();
    const { card, answer, text } = page;
    await press(page, card('u2').querySelector<HTMLElement>('app-row-menu summary')!);
    await press(page, card('u2').querySelector<HTMLElement>('[data-test="down"]')!);
    const logged = vi.spyOn(console, 'error');

    await answer('POST', 'drafts/d1/units/u2/move', { message: 'No text u2' }, 404);
    await answer('GET', 'facts', facts());
    await answer('GET', 'applications/a1/draft', draft({ revision: 6 }, units().slice(0, 1)));

    expect(card('u2')).toBeNull();
    expect(text('[data-test="action-error"]')).toContain('No text u2');
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it.each(['line', 'section'])(
    'ends a %s’s move quietly when the page is left before its answer',
    async (what) => {
      const page = await open();
      const { root, card, answer } = page;
      const row = what === 'line' ? card('u2') : root.querySelector<HTMLElement>('section header')!;
      const name = what === 'line' ? 'down' : 'section-down';
      await press(page, row.querySelector<HTMLElement>('app-row-menu summary')!);
      await press(page, row.querySelector<HTMLElement>(`[data-test="${name}"]`)!);
      const logged = vi.spyOn(console, 'error');

      const left = TestBed.inject(Router).navigateByUrl('/applications');
      await page.tick();
      // the page waits for the move before it goes
      await answer(
        what === 'line' ? 'POST' : 'PUT',
        what === 'line' ? 'drafts/d1/units/u2/move' : 'drafts/d1/section-order',
        draft({ revision: 6 }),
      );
      expect(await left).toBe(true);
      await page.tick();

      expect(logged).not.toHaveBeenCalled();
      logged.mockRestore();
    },
  );

  // the page waits for the move that is sent, but not for the read that follows a refusal
  it.each(['line', 'section'])(
    'ends a refused %s move quietly when the page is left before the draft is read again',
    async (what) => {
      const page = await open();
      const { root, card, answer } = page;
      const row = what === 'line' ? card('u2') : root.querySelector<HTMLElement>('section header')!;
      const name = what === 'line' ? 'down' : 'section-down';
      await press(page, row.querySelector<HTMLElement>('app-row-menu summary')!);
      await press(page, row.querySelector<HTMLElement>(`[data-test="${name}"]`)!);
      const logged = vi.spyOn(console, 'error');

      const left = TestBed.inject(Router).navigateByUrl('/applications');
      await page.tick();
      await answer(
        what === 'line' ? 'POST' : 'PUT',
        what === 'line' ? 'drafts/d1/units/u2/move' : 'drafts/d1/section-order',
        { message: 'The draft was changed' },
        409,
      );
      expect(await left).toBe(true);
      await page.tick();
      await answer('GET', 'facts', facts());
      await answer('GET', 'applications/a1/draft', draft({ revision: 6 }));

      expect(logged).not.toHaveBeenCalled();
      logged.mockRestore();
    },
  );

  it('saves a typed line first when a menu moves it, and keeps its words', async () => {
    const { card, field, type, click, answer, none } = await open();
    await type('u1', 'Built a store');
    const summary = card('u1').querySelector<HTMLElement>('app-row-menu summary')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    summary.dispatchEvent(down);
    // so the field keeps the focus, and no save takes the menu away under the pointer
    expect(down.defaultPrevented).toBe(true);
    summary.click();

    await click('down', card('u1'));
    none('POST', 'drafts/d1/units/u1/move');
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'Built a store'));
    const next = saved('u1', 'Built a store');
    const lines = next.document.sections[0]!.entries[0]!.units;
    lines.splice(0, 2, lines[1]!, lines[0]!);
    await answer('POST', 'drafts/d1/units/u1/move', next);
    await answer('POST', 'drafts/d1/verify', { runId: 'v1' });

    expect(field('u1').value).toBe('Built a store');
  });

  it('highlights the claim that needs a look', async () => {
    const data = draft();
    data.truth['u3'] = flagged('alerts');
    const { card, text } = await open(data);

    expect(text('[data-test="claim"] .highlight', card('u3'))).toBe('alerts');
    expect(text('[data-test="claim"]', card('u3'))).toContain(
      '“alerts” is not shown by the facts.',
    );
  });

  it('puts the controls of the lines away while the preview is large', async () => {
    const { root, tick, answer, click } = await open();
    await tick(600);
    await answer('GET', 'drafts/d1/preview', {
      revision: 5,
      pages: ['<svg/>'],
      pageCount: 1,
      overflow: null,
    });
    const controls = () => root.querySelector<HTMLElement>('app-finalize')!;
    expect(controls().hidden).toBe(false);

    await click('larger');
    expect(controls().hidden).toBe(true);
    await click('larger');
    expect(controls().hidden).toBe(false);
  });
});

// a draft with every line approved, which can be finalized
const ready = (change: Partial<DraftResponse> = {}) => {
  const data = draft(change);
  for (const id of ['u1', 'u2', 'u3']) {
    data.truth[id] = truth({ approvedAt: '2026-01-03T00:00:00Z' });
  }
  return data;
};
const FINALIZE = 'drafts/d1/finalize';
const CHANGED_SINCE = 'The draft was changed since you opened it';
const VERSION: VersionSummary = {
  id: 'v1',
  number: 1,
  createdAt: '2026-01-05T12:00:00Z',
  pageCount: 1,
  draftRevision: 5,
  factsChanged: false,
};

describe('EditorPage: finalize', () => {
  afterEach(() => vi.useRealTimers());

  const opened = async (data = ready(), status = STATUS) => {
    const page = await open(data, facts(), status);
    const button = () => page.root.querySelector<HTMLButtonElement>('[data-test="finalize"]')!;
    const refusal = () => page.text('[data-test="refusal"]');
    // the click, the server's refusal, and what is then read again
    const refused = async (body: object, code = 422, next = data) => {
      await page.click('finalize');
      await page.answer('POST', FINALIZE, body, code);
      await page.answer('GET', 'facts', facts());
      await page.answer('GET', 'applications/a1/draft', next);
    };
    return { ...page, button, refusal, refused };
  };

  it('says how many lines are left, and is off while one is', async () => {
    const { button, text, click, card, answer } = await opened(draft());

    expect(button().disabled).toBe(true);
    expect(text('[data-test="open-lines"]')).toBe(
      '2 lines are left to approve before you can finalize.',
    );
    const next = draft();
    next.truth['u2'] = truth({ approvedAt: '2026-01-04T00:00:00Z' });
    await click('approve', card('u2'));
    await answer('POST', 'drafts/d1/units/u2/approve', next);

    expect(button().disabled).toBe(true);
    expect(text('[data-test="open-lines"]')).toBe(
      '1 line is left to approve before you can finalize.',
    );
  });

  it('finalizes once for two clicks, shows the warnings and offers the download', async () => {
    const { button, click, sent, tick, all, text, root } = await opened();
    expect(button().disabled).toBe(false);
    expect(root.querySelector('[data-test="open-lines"]')).toBeNull();

    button().click();
    button().click();
    await tick();
    const request = sent('POST', FINALIZE);
    expect(request.request.body).toEqual({ expectedRevision: 5 });
    expect(button().disabled).toBe(true);
    const warnings = [
      '1 open suggestion is not part of this version.',
      `Your contact details changed ${MARKUP}`,
    ];
    request.flush({ versionId: 'v1', number: 1, warnings });
    await tick();

    expect(button().disabled).toBe(false);
    expect(text('[data-test="ready"]')).toContain('Version 1 is ready.');
    expect(all('[data-test="warning"]').map((li) => li.textContent?.trim())).toEqual(warnings);
    expect(root.querySelector('[data-test="ready"] [data-test="download"]')).not.toBeNull();
    expect(root.querySelector('img[src="x"]')).toBeNull();
    // the list under the lines is read again
    sent('GET', 'applications/a1/versions').flush([VERSION]);
    await tick();
    expect(all('[data-test="version"]')).toHaveLength(1);
    await click('download', root.querySelector('[data-test="ready"]')!);
    sent('GET', 'versions/v1/pdf');
  });

  it('says of a version under the lines that the draft has changed since it', async () => {
    const { text } = await open(ready({ revision: 6 }), facts(), STATUS, true, [VERSION]);

    expect(text('[data-test="version"]')).toContain('Version 1 is older than your draft.');
  });

  it('saves a waiting text first, and finalizes nothing where that takes an approval', async () => {
    const { type, click, answer, none, refusal, button } = await opened();

    await type('u1', 'New words');
    await click('finalize');
    none('POST', FINALIZE);
    await answer('PATCH', 'drafts/d1/units/u1', saved('u1', 'New words'));

    none('POST', FINALIZE);
    expect(refusal()).toBe(
      'Nothing was finalized: a line has changed. Approve it again, then finalize.',
    );
    expect(button().disabled).toBe(true);
  });

  it('finalizes past a waiting text that changes nothing', async () => {
    const { type, click, sent, none } = await opened();

    await type('u1', 'Built the billing store in Go ');
    await click('finalize');

    none('PATCH', 'drafts/d1/units/u1');
    expect(sent('POST', FINALIZE).request.body).toEqual({ expectedRevision: 5 });
  });

  it('finalizes nothing while a text could not be saved', async () => {
    const { type, click, answer, none, refusal, tick } = await opened();
    await type('u1', 'New words');
    await tick(800);
    await answer('PATCH', 'drafts/d1/units/u1', { message: 'No database' }, 503);

    await click('finalize');
    await answer('PATCH', 'drafts/d1/units/u1', { message: 'No database' }, 503);

    none('POST', FINALIZE);
    expect(refusal()).toBe('Save or discard your unsaved text first.');
  });

  it('sends the revision that was on the page at the click, not a later one', async () => {
    const { root, tick, click, answer, sent, refusal } = await opened();
    const two = root.querySelector<HTMLInputElement>('input[value="2"]')!;
    two.checked = true;
    two.dispatchEvent(new Event('change'));
    await tick();

    await click('finalize');
    const next = ready({ revision: 6 });
    await answer('PUT', 'drafts/d1/page-target', next);
    const request = sent('POST', FINALIZE);
    expect(request.request.body).toEqual({ expectedRevision: 5 });
    request.flush({ message: CHANGED_SINCE }, { status: 409, statusText: 'x' });
    await tick();
    await answer('GET', 'facts', facts());
    await answer('GET', 'applications/a1/draft', next);

    // what is true also where the draft could not be read again
    expect(refusal()).toBe(
      `${CHANGED_SINCE}. Look it over, then finalize again. If it is refused again, reload the page.`,
    );
  });

  it('is off while a text is saved', async () => {
    const { type, tick, button } = await opened();
    await type('u1', 'New words');
    expect(button().disabled).toBe(false);

    await tick(800);

    expect(button().disabled).toBe(true);
  });

  it.each([
    ['tailor', 'the resume is written'],
    ['verify', 'a check runs'],
  ])('is off while %s: %s', async (kind) => {
    const { button } = await opened(ready(), {
      ...STATUS,
      [kind]: { id: 'r1', status: 'running' },
    });

    expect(button().disabled).toBe(true);
  });

  it('lists what is open, with the way to each place', async () => {
    const { refused, refusal, all, click, card, root } = await opened();
    await refused({
      message: 'This resume is not ready to be finalized.',
      open: [
        { entryId: 'e1', unitId: 'u2', codes: ['not_approved'] },
        { entryId: 'e2', unitId: null, codes: ['name_mismatch'] },
      ],
    });

    expect(refusal()).toContain('This resume is not ready to be finalized.');
    expect(all('[data-test="place"]').map((b) => b.textContent?.trim())).toEqual([
      'Planned the delivery routes',
      'The heading of Student, Example Works',
    ]);
    await click('place');
    expect(document.activeElement).toBe(card('u2'));
    await click('place', root, 1);
    expect(document.activeElement).toBe(root.querySelector('#entry-e2'));
  });

  it.each([
    [{ sectionId: 'work', unitIds: ['u2', 'u3'] }, 'These lines are past the end:', 2],
    [{ sectionId: 'skills', unitIds: [] }, 'This section is past the end:', 1],
  ])('names what is past the end of the pages: %o', async (overflow, title, places) => {
    const { refused, refusal, all } = await opened();
    const message = 'The resume has 2 pages and has to fit on 1.';

    await refused({ message, overflow });

    expect(refusal()).toContain(message);
    expect(refusal()).toContain(title);
    expect(all('[data-test="place"]')).toHaveLength(places);
  });

  it('says which text the PDF does not read back', async () => {
    const { refused, refusal, all } = await opened();

    await refused({
      message: 'The text of the PDF does not read back as it was written.',
      extraction: {
        ok: false,
        missing: ['u1'],
        outOfOrder: ['e2'],
        noHeadings: ['skills'],
        contactFound: false,
      },
    });

    expect(refusal()).toContain('Not found in the PDF:');
    expect(refusal()).toContain('Out of order in the PDF:');
    expect(refusal()).toContain('Section headings not found in the PDF:');
    expect(refusal()).toContain('Your name or a contact detail is not in the PDF as written.');
    expect(all('[data-test="place"]').map((b) => b.textContent?.trim())).toEqual([
      'Built the billing store in Go',
      'The heading of Student, Example Works',
      'Skills',
    ]);
  });

  it.each([
    [500, { message: 'The typesetter failed' }, 'The typesetter failed'],
    [503, { message: 'The typesetter is busy' }, 'The typesetter is busy'],
  ])('shows the message of a %i, and can be tried again', async (code, body, message) => {
    const { click, answer, refusal, button, sent } = await opened();

    await click('finalize');
    await answer('POST', FINALIZE, body, code);

    expect(refusal()).toBe(message);
    expect(button().disabled).toBe(false);
    // the version may have been made all the same
    sent('GET', 'applications/a1/versions');
    await click('finalize');
    expect(refusal()).toBe('');
  });

  it('forgets a refusal once a line that it names is approved, without a new revision', async () => {
    const { refused, refusal, click, card, answer } = await opened();
    const before = ready();
    before.truth['u2'] = truth();
    const open = [{ entryId: 'e1', unitId: 'u2', codes: ['not_approved'] }];
    await refused({ message: 'This resume is not ready.', open }, 422, before);
    expect(refusal()).toContain('This resume is not ready.');

    await click('approve', card('u2'));
    await answer('POST', 'drafts/d1/units/u2/approve', ready());

    expect(refusal()).toBe('');
  });

  it('keeps a refusal while the draft reads the same', async () => {
    const { refused, refusal, click, answer } = await opened();
    await refused({ message: 'This resume has no text yet.' });

    await click('approve-all');
    await answer('POST', 'drafts/d1/approve-all', ready());

    expect(refusal()).toBe('This resume has no text yet.');
  });

  it('forgets a refusal once the unsaved text that it names is gone', async () => {
    const { type, click, tick, refusal, none } = await opened();
    await type('u1', '');
    await click('finalize');
    expect(refusal()).toBe('Save or discard your unsaved text first.');

    // typed back, so nothing is sent and the draft reads as before
    await type('u1', 'Built the billing store in Go');
    await tick(800);

    none('PATCH', 'drafts/d1/units/u1');
    expect(refusal()).toBe('');

    // nor does it come back when as many texts wait again
    await type('u3', 'Other words');
    expect(refusal()).toBe('');
  });

  it('forgets a refusal once the resume has changed', async () => {
    const { refused, refusal, root, tick, answer } = await opened();
    await refused({ message: 'This resume has no text yet.' });
    expect(refusal()).toBe('This resume has no text yet.');

    const two = root.querySelector<HTMLInputElement>('input[value="2"]')!;
    two.checked = true;
    two.dispatchEvent(new Event('change'));
    await tick();
    await answer('PUT', 'drafts/d1/page-target', ready({ revision: 6 }));

    expect(refusal()).toBe('');
  });
});
