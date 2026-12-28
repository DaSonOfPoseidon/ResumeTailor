import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  type ContainerResponse,
  CreateFactRequest,
  type FactPayload,
  type FactResponse,
  type FactsResponse,
} from '@resumetailor/shared';
import { FactsPage } from './facts.page';

const fact = (
  id: string,
  containerId: string | null,
  payload: FactPayload,
  status: 'pending' | 'rejected' = 'pending',
): FactResponse => ({
  id,
  kind: payload.kind,
  containerId,
  status: 'active',
  current: null,
  before: null,
  newest: {
    id: `r-${id}`,
    number: 1,
    payload,
    source: { kind: 'manual' },
    status,
    note: null,
    createdAt: '2026-12-23T00:00:00Z',
  },
});

const job = (title: string, start: string, end: string): FactPayload => ({
  kind: 'employment',
  schemaVersion: 1,
  employer: 'Example Works',
  title,
  location: null,
  period: { start, end },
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
  action: 'built',
  object: 'a page',
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
});
const project: FactPayload = {
  kind: 'project',
  schemaVersion: 1,
  name: 'Sample Tool',
  period: { start: '2022', end: 'present' },
  url: null,
};
const degree: FactPayload = {
  kind: 'education',
  schemaVersion: 1,
  institution: 'Sample College',
  credential: 'BSc',
  field: null,
  period: { start: null, end: '2018' },
};

// ids that the API's schema takes
const id = (n: number) => `3f0b9f0e-3a52-4d38-9a51-0d0f5a5f0a${String(n).padStart(2, '0')}`;
const [FIRST_JOB, SECOND_JOB, TOOL, OLD_SITE, COLLEGE] = [id(1), id(2), id(3), id(4), id(5)];

const RECORD: FactsResponse = {
  containers: [
    { id: FIRST_JOB, kind: 'job', name: 'Example Works' },
    { id: SECOND_JOB, kind: 'job', name: 'Example Works' },
    { id: TOOL, kind: 'project', name: 'Sample Tool' },
    { id: OLD_SITE, kind: 'project', name: 'Old Site' },
    { id: COLLEGE, kind: 'school', name: 'Sample College' },
  ] satisfies ContainerResponse[],
  facts: [
    fact('e1', FIRST_JOB, job('Engineer', '2018', '2020')),
    fact('e2', SECOND_JOB, job('Lead', '2020', 'present')),
    fact('p1', TOOL, project),
    fact('a1', OLD_SITE, line('Built the old site')),
    fact('d1', COLLEGE, degree),
  ],
};
const EMPTY: FactsResponse = { containers: [], facts: [] };

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  fixture.detectChanges();
}

async function render(record: FactsResponse = RECORD) {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(FactsPage);
  fixture.detectChanges();
  const answer = async (data: FactsResponse) => {
    http.expectOne('/api/facts').flush(data);
    await settle(fixture);
    // the record asks how many facts lack something
    http.expectOne('/api/facts/gaps').flush({ run: null, items: [] });
    http.expectOne('/api/facts/doubles').flush({ run: null, merges: [], lines: [], toCompare: 0 });
    await settle(fixture);
  };
  await answer(record);
  const root = fixture.nativeElement as HTMLElement;
  const form = () => root.querySelector<HTMLElement>('app-add-fact');
  const inForm = <T extends Element = HTMLInputElement>(selector: string) =>
    form()!.querySelector<T>(selector);
  const click = async (element: HTMLElement) => {
    element.focus();
    element.click();
    await settle(fixture);
  };
  const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!;
  const open = () => click(button('add-fact'));
  // "Add to this" of the nth group with that heading
  const openIn = (heading: string, nth = 0) => {
    const groups = Array.from(root.querySelectorAll('section.group')).filter(
      (group) => group.querySelector('h2')!.textContent === heading,
    );
    return click(groups[nth]!.querySelector<HTMLButtonElement>('[data-test="add-here"]')!);
  };
  const choose = async (name: string, value: string) => {
    const select = inForm<HTMLSelectElement>(`select[name="${name}"]`)!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
    await settle(fixture);
  };
  const type = async (name: string, value: string) => {
    const box = inForm(`[name="${name}"]`)!;
    box.value = value;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
  };
  const submit = async () => {
    inForm<HTMLFormElement>('form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle(fixture);
  };
  const problem = () => form()!.querySelector('[role="alert"]')?.textContent?.trim();
  // the choices of a select, as they are read
  const options = (name: string) =>
    Array.from(form()!.querySelectorAll(`select[name="${name}"] option`), (option) =>
      option.textContent!.trim(),
    );
  // what is sent, which the API's schema must take
  const sent = () => {
    const request = http.expectOne((r) => r.method === 'POST' && r.url === '/api/facts');
    expect(CreateFactRequest.safeParse(request.request.body).error).toBeUndefined();
    return request;
  };
  const sentNothing = () => http.expectNone((r) => r.method === 'POST');
  const save = async () => {
    await submit();
    return sent();
  };
  return {
    fixture,
    http,
    root,
    form,
    inForm,
    button,
    click,
    open,
    openIn,
    choose,
    type,
    submit,
    save,
    sent,
    sentNothing,
    problem,
    options,
    answer,
  };
}

const added = (factId: string) => ({ factId, revisionId: `r-${factId}` });
const withFact = (record: FactsResponse, more: FactResponse): FactsResponse => ({
  ...record,
  facts: [...record.facts, more],
});

describe('adding a fact by hand', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('is offered beside the import when there is nothing yet', async () => {
    const page = await render(EMPTY);
    expect(page.root.querySelector('a.button')!.getAttribute('href')).toBe('/import');
    await page.open();
    expect(document.activeElement).toBe(page.inForm('select[name="what"]'));

    await page.choose('what', 'skill_claim');
    await page.type('skill', 'Go');
    const request = await page.save();
    expect(request.request.body).toEqual({ containerId: null, payload: skill('Go') });
    // a second save while the first one runs sends nothing
    await page.submit();
    page.sentNothing();
    request.flush(added('s1'));
    await settle(page.fixture);
    await page.answer({ containers: [], facts: [fact('s1', null, skill('Go'))] });

    expect(page.form()).toBeNull();
    const row = page.root.querySelector('[data-test="fact"]')!;
    expect(row.textContent).toContain('Waiting');
    expect(document.activeElement).toBe(row);
  });

  it('shows why the server refused it, and keeps what was typed', async () => {
    const page = await render();
    await page.open();
    await page.choose('what', 'certification');
    await page.type('name', 'Forklift');
    (await page.save()).flush(
      { message: 'name: too long' },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle(page.fixture);
    await page.answer(RECORD);
    expect(page.problem()).toBe('name: too long');
    expect(page.inForm('[name="name"]')!.value).toBe('Forklift');

    const again = await page.save();
    expect(again.request.body).toEqual({
      containerId: null,
      payload: {
        kind: 'certification',
        schemaVersion: 1,
        name: 'Forklift',
        issuer: null,
        issued: null,
        expires: null,
      },
    });
    again.flush(added('c1'));
    await settle(page.fixture);
    await page.answer(RECORD);
    expect(page.form()).toBeNull();
  });

  it('asks what a fact about eligibility is about', async () => {
    const page = await render();
    await page.open();
    await page.choose('what', 'eligibility');
    await page.type('statement', 'Can travel twice a month');
    await page.choose('topic', 'travel');
    const request = await page.save();
    expect(request.request.body).toEqual({
      containerId: null,
      payload: {
        kind: 'eligibility',
        schemaVersion: 1,
        topic: 'travel',
        statement: 'Can travel twice a month',
      },
    });
    request.flush(added('t1'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('lists an achievement under a job or a project, told apart when their names repeat', async () => {
    const page = await render();
    await page.open();
    expect(page.options('where')).toEqual([
      'Choose one',
      'Example Works, Engineer, 2018 to 2020',
      'Example Works, Lead, 2020 to present',
      'Sample Tool',
      'Old Site',
      'A new job',
      'A new project',
    ]);
    await page.type('text', 'Cut the build time');
    await page.submit();
    page.sentNothing();
    expect(page.problem()).toContain('“Listed under”');

    await page.choose('where', SECOND_JOB);
    const request = await page.save();
    expect(request.request.body).toMatchObject({
      containerId: SECOND_JOB,
      payload: { kind: 'accomplishment', text: 'Cut the build time', use: 'free' },
    });
    request.flush(added('n1'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('numbers two jobs that read the same', async () => {
    const page = await render({
      containers: RECORD.containers.slice(0, 2),
      facts: [fact('a1', FIRST_JOB, line('One')), fact('a2', SECOND_JOB, line('Two'))],
    });
    await page.open();
    expect(page.options('where').slice(1, 3)).toEqual([
      'Example Works, no title or dates (1)',
      'Example Works, no title or dates (2)',
    ]);
  });

  it('makes a new job or project for an achievement, or takes the listed one of that name', async () => {
    const page = await render();
    await page.open();
    await page.type('text', 'Ran the meetup');
    await page.choose('where', 'new:project');
    await page.type('newName', '   ');
    await page.submit();
    page.sentNothing();
    expect(page.problem()).toContain('Enter a name');

    await page.type('newName', '  Meetup ');
    const made = await page.save();
    expect(made.request.body).toMatchObject({
      containerId: null,
      newContainer: { kind: 'project', name: 'Meetup' },
    });
    made.flush({ message: 'Too long' }, { status: 400, statusText: 'Bad Request' });
    await settle(page.fixture);
    await page.answer(RECORD);

    await page.type('newName', ' old   SITE ');
    const listed = await page.save();
    expect(listed.request.body).toMatchObject({ containerId: OLD_SITE });
    expect(listed.request.body).not.toHaveProperty('newContainer');
    listed.flush(added('n1'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('asks which one is meant when two jobs have the typed name', async () => {
    const page = await render();
    await page.open();
    await page.type('text', 'Ran the meetup');
    await page.choose('where', 'new:job');
    await page.type('newName', 'example works');
    await page.submit();
    page.sentNothing();
    expect(page.problem()).toContain('listed more than once');
  });

  it('gives every job entered by hand a group of its own, named after the employer', async () => {
    const page = await render();
    await page.open();
    await page.choose('what', 'employment');
    expect(page.inForm('select[name="where"]')).toBeNull();
    await page.submit();
    page.sentNothing();
    expect(page.problem()).toContain('employer or the title');

    // a second job at an employer that is listed
    await page.type('employer', 'Example Works');
    await page.type('title', 'Intern');
    const request = await page.save();
    expect(request.request.body).toEqual({
      containerId: null,
      newContainer: { kind: 'job', name: 'Example Works' },
      payload: {
        kind: 'employment',
        schemaVersion: 1,
        employer: 'Example Works',
        title: 'Intern',
        location: null,
        period: { start: null, end: null },
      },
    });
    request.flush(added('e3'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('names a job without an employer after its title', async () => {
    const page = await render(EMPTY);
    await page.open();
    await page.choose('what', 'employment');
    await page.type('title', 'Freelance writer');
    const request = await page.save();
    expect(request.request.body).toMatchObject({
      newContainer: { kind: 'job', name: 'Freelance writer' },
    });
    request.flush(added('e3'));
    await settle(page.fixture);
    await page.answer(EMPTY);
  });

  it('puts a degree in the listed school of that name, or in a new one', async () => {
    const page = await render();
    await page.open();
    await page.choose('what', 'education');
    await page.type('credential', 'MSc');
    await page.submit();
    page.sentNothing();
    expect(page.problem()).toContain('“School”');

    await page.type('institution', 'sample  college');
    const listed = await page.save();
    expect(listed.request.body).toMatchObject({ containerId: COLLEGE });
    listed.flush({ message: 'Too long' }, { status: 400, statusText: 'Bad Request' });
    await settle(page.fixture);
    await page.answer(RECORD);

    await page.type('institution', 'Other College');
    const made = await page.save();
    expect(made.request.body).toMatchObject({
      containerId: null,
      newContainer: { kind: 'school', name: 'Other College' },
    });
    made.flush(added('d2'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('gives the dates of a project only to one that lacks them', async () => {
    const page = await render();
    await page.open();
    await page.choose('what', 'project');
    expect(page.options('where')).toEqual([
      'A new project, named under “Project name” below',
      'Old Site',
    ]);
    await page.submit();
    page.sentNothing();
    expect(page.problem()).toContain('“Project name”');

    await page.type('name', 'sample tool');
    await page.submit();
    page.sentNothing();
    expect(page.problem()).toContain('already has its name, dates and link');

    await page.type('name', 'New Tool');
    const made = await page.save();
    expect(made.request.body).toMatchObject({
      containerId: null,
      newContainer: { kind: 'project', name: 'New Tool' },
    });
    made.flush(added('p2'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('lets a rejected or retired project fact be replaced', async () => {
    const page = await render({
      ...RECORD,
      facts: [
        fact('p1', TOOL, project, 'rejected'),
        { ...fact('p2', OLD_SITE, project), status: 'retired' },
      ],
    });
    await page.open();
    await page.choose('what', 'project');
    expect(page.options('where')).toContain('Sample Tool');
    expect(page.options('where')).toContain('Old Site');
  });

  it('offers in a group what can stand there', async () => {
    const page = await render();

    await page.openIn('Example Works', 1);
    expect(page.inForm('select[name="what"]')).toBeNull();
    expect(page.inForm('select[name="where"]')).toBeNull();
    expect(document.activeElement).toBe(page.inForm('textarea[name="text"]'));
    await page.type('text', 'Hired two people');
    const request = await page.save();
    expect(request.request.body).toMatchObject({ containerId: SECOND_JOB });
    request.flush(added('n1'));
    await settle(page.fixture);
    await page.answer(withFact(RECORD, fact('n1', SECOND_JOB, line('Hired two people'))));
    expect(page.form()).toBeNull();
    expect(document.activeElement!.textContent).toContain('Hired two people');

    await page.openIn('Sample Tool');
    expect(page.inForm('select[name="what"]')).toBeNull();
    await page.click(page.inForm<HTMLButtonElement>('[data-test="discard"]')!);
  });

  it('adds the dates of a project that was imported without them', async () => {
    const page = await render();
    await page.openIn('Old Site');
    expect(page.options('what')).toEqual(['Something I achieved', 'A project and its dates']);
    await page.choose('what', 'project');
    expect(page.inForm('[name="name"]')!.value).toBe('Old Site');
    await page.type('start', '2019');
    const request = await page.save();
    expect(request.request.body).toEqual({
      containerId: OLD_SITE,
      payload: {
        kind: 'project',
        schemaVersion: 1,
        name: 'Old Site',
        period: { start: '2019', end: null },
        url: null,
      },
    });
    request.flush(added('p2'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  // a job made for an achievement, one whose job fact is retired, and two entries that an import had to
  // name after something else
  const [WRITING, SHOP, UNTITLED, DIPLOMA] = [id(6), id(7), id(8), id(9)];
  const HEADLESS: FactsResponse = {
    containers: [
      { id: SHOP, kind: 'job', name: 'Corner Shop' },
      { id: WRITING, kind: 'job', name: 'Freelance writer' },
      { id: UNTITLED, kind: 'project', name: 'Untitled project' },
      { id: DIPLOMA, kind: 'school', name: 'Welding diploma' },
    ],
    facts: [
      fact('a1', SHOP, line('Ran the till')),
      {
        ...fact('e1', WRITING, {
          kind: 'employment',
          schemaVersion: 1,
          employer: null,
          title: 'Freelance writer',
          location: null,
          period: { start: null, end: null },
        }),
        status: 'retired',
      },
      fact('a2', WRITING, line('Wrote a column')),
      fact('a3', UNTITLED, line('Built a kite')),
      fact('d1', DIPLOMA, {
        kind: 'education',
        schemaVersion: 1,
        institution: null,
        credential: 'Welding diploma',
        field: null,
        period: { start: null, end: null },
      }),
    ],
  };

  it('adds the title and dates of a job that lacks them', async () => {
    const page = await render(HEADLESS);
    await page.openIn('Corner Shop');
    expect(page.options('what')).toEqual(['Something I achieved', 'A job and its dates']);
    await page.choose('what', 'employment');
    expect(page.inForm('[name="employer"]')!.value).toBe('Corner Shop');
    await page.type('title', 'Cashier');
    const request = await page.save();
    expect(request.request.body).toMatchObject({
      containerId: SHOP,
      payload: { kind: 'employment', employer: 'Corner Shop', title: 'Cashier' },
    });
    expect(request.request.body).not.toHaveProperty('newContainer');
    request.flush(added('e9'));
    await settle(page.fixture);
    await page.answer(HEADLESS);
  });

  it('fills in no name where the entry was named after something else', async () => {
    const page = await render(HEADLESS);
    for (const [heading, kind, field] of [
      ['Freelance writer', 'employment', 'employer'],
      ['Untitled project', 'project', 'name'],
      ['Welding diploma', 'education', 'institution'],
    ] as const) {
      await page.openIn(heading);
      if (page.inForm('select[name="what"]')) {
        await page.choose('what', kind);
      }
      expect(page.inForm(`[name="${field}"]`)!.value).toBe('');
      await page.click(page.inForm<HTMLButtonElement>('[data-test="discard"]')!);
    }
  });

  it('fills in no degree as the school, also after the degree was edited', async () => {
    const page = await render({
      ...HEADLESS,
      facts: [
        fact('d1', DIPLOMA, {
          kind: 'education',
          schemaVersion: 1,
          institution: null,
          credential: 'Welding diploma, level 2',
          field: null,
          period: { start: null, end: null },
        }),
      ],
    });
    await page.openIn('Welding diploma');
    expect(page.inForm('[name="institution"]')!.value).toBe('');
  });

  it('fills in the name of the school or project that is chosen at the top', async () => {
    const page = await render();
    await page.open();
    await page.choose('what', 'education');
    await page.type('credential', 'MSc');
    await page.choose('where', COLLEGE);
    expect(page.inForm('[name="institution"]')!.value).toBe('Sample College');
    expect(page.inForm('[name="credential"]')!.value).toBe('MSc');
    await page.choose('where', '');
    expect(page.inForm('[name="institution"]')!.value).toBe('');

    await page.choose('what', 'project');
    await page.choose('where', OLD_SITE);
    expect(page.inForm('[name="name"]')!.value).toBe('Old Site');
    const request = await page.save();
    expect(request.request.body).toMatchObject({
      containerId: OLD_SITE,
      payload: { kind: 'project', name: 'Old Site' },
    });
    request.flush(added('p2'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('asks which one is meant when two schools or projects have the typed name', async () => {
    const page = await render({
      containers: [
        { id: TOOL, kind: 'project', name: 'Kite' },
        { id: OLD_SITE, kind: 'project', name: 'Kite' },
        { id: COLLEGE, kind: 'school', name: 'Sample College' },
        { id: DIPLOMA, kind: 'school', name: 'Sample College' },
      ],
      facts: [],
    });
    await page.open();
    for (const [kind, field, name] of [
      ['project', 'name', 'kite'],
      ['education', 'institution', 'sample college'],
    ] as const) {
      await page.choose('what', kind);
      await page.type(field, name);
      await page.submit();
      page.sentNothing();
      expect(page.problem()).toContain('listed more than once');
    }
  });

  it('adds another degree to a school, with its name filled in', async () => {
    const page = await render();
    await page.openIn('Sample College');
    expect(page.inForm('[name="institution"]')!.value).toBe('Sample College');
    await page.type('credential', 'MSc');
    const request = await page.save();
    expect(request.request.body).toMatchObject({
      containerId: COLLEGE,
      payload: { kind: 'education', institution: 'Sample College', credential: 'MSc' },
    });
    request.flush(added('d2'));
    await settle(page.fixture);
    await page.answer(RECORD);
  });

  it('sends nothing when it is cancelled, and goes back to the button', async () => {
    const page = await render();
    await page.openIn('Example Works');
    // one form at a time, so that what was typed is not thrown away
    expect(page.button('add-fact').disabled).toBe(true);
    const opener = page.root.querySelector<HTMLButtonElement>('[data-test="add-here"]')!;
    expect(opener.disabled).toBe(true);
    await page.click(page.inForm<HTMLButtonElement>('[data-test="discard"]')!);
    page.sentNothing();
    expect(page.form()).toBeNull();
    expect(document.activeElement).toBe(opener);

    await page.open();
    await page.click(page.inForm<HTMLButtonElement>('[data-test="discard"]')!);
    expect(document.activeElement).toBe(page.button('add-fact'));
  });

  it('keeps the form of a group whose facts are all gone from view', async () => {
    const page = await render();
    await page.openIn('Sample College');
    await page.type('field', 'Physics');
    const reject = page.root.querySelector<HTMLButtonElement>(
      '[aria-describedby="text-r-d1"][data-test="reject"]',
    )!;
    await page.click(reject);
    page.http.expectOne('/api/facts/revisions/r-d1/decision').flush(null);
    await settle(page.fixture);
    await page.answer({
      ...RECORD,
      facts: RECORD.facts.map((f) => (f.id === 'd1' ? fact('d1', COLLEGE, degree, 'rejected') : f)),
    });
    expect(page.inForm('[name="field"]')!.value).toBe('Physics');
    await page.click(page.inForm<HTMLButtonElement>('[data-test="discard"]')!);
    // the group is gone with its button
    expect(document.activeElement).toBe(page.button('add-fact'));
  });
});
