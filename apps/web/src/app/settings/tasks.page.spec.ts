import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { Model, TaskModel } from './settings-api';
import { TasksPage } from './tasks.page';

const model = (id: string, label: string, status: Model['status'] = 'active'): Model => ({
  id,
  providerId: 'p1',
  providerName: 'host',
  label,
  status,
  currentRevision: null,
});

const alpha = model('a', 'Alpha');
const beta = model('b', 'Beta');
const gamma = model('c', 'Gamma');
const oldOne = model('r', 'Old', 'retired');

// Lets the promises of the page's requests resolve, then renders
async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  fixture.detectChanges();
}

async function render(task: TaskModel | TaskModel[], models: Model[]) {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(TasksPage);
  fixture.detectChanges();
  http.expectOne('/api/settings/tasks').flush([task].flat());
  http.expectOne('/api/settings/models').flush(models);
  await settle(fixture);
  return { fixture, http, root: fixture.nativeElement as HTMLElement };
}

const submit = (root: HTMLElement) =>
  root
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

async function pick(fixture: ComponentFixture<unknown>, select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(fixture);
}

describe('TasksPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  // the API refuses a task that names a retired model
  it('shows a retired primary as selected and labelled, and saves only once another is picked', async () => {
    const { fixture, http, root } = await render(
      { taskName: 'extract', modelConfigId: 'r', fallbackModelConfigIds: [] },
      [alpha, oldOne],
    );

    const select = root.querySelector<HTMLSelectElement>('select[name="primary"]')!;
    expect(select.value).toBe('r');
    expect(select.selectedOptions[0]!.textContent).toContain('Old (retired)');

    const save = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save.disabled).toBe(true);
    expect(root.querySelector('[data-test="retired-note"]')!.textContent).toContain('retired');
    submit(root);
    http.expectNone({ method: 'PUT', url: '/api/settings/tasks/extract' });

    await pick(fixture, select, 'a');
    expect(save.disabled).toBe(false);
    expect(root.querySelector('[data-test="retired-note"]')).toBeNull();
    submit(root);
    const request = http.expectOne({ method: 'PUT', url: '/api/settings/tasks/extract' });
    expect(request.request.body).toEqual({ modelConfigId: 'a', fallbackModelConfigIds: [] });
    request.flush({});
    await settle(fixture);
    http.expectOne('/api/settings/tasks').flush([]);
    http.expectOne('/api/settings/models').flush([alpha, oldOne]);
  });

  it('an unassigned primary shows a placeholder and Save stays disabled until one is picked', async () => {
    const { fixture, http, root } = await render(
      { taskName: 'extract', modelConfigId: null, fallbackModelConfigIds: [] },
      [alpha, beta],
    );
    const save = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const select = root.querySelector<HTMLSelectElement>('select[name="primary"]')!;
    expect(select.value).toBe('');
    expect(save.disabled).toBe(true);

    await pick(fixture, select, 'b');
    expect(save.disabled).toBe(false);

    submit(root);
    const request = http.expectOne({ method: 'PUT', url: '/api/settings/tasks/extract' });
    expect(request.request.body).toEqual({ modelConfigId: 'b', fallbackModelConfigIds: [] });
    request.flush({});
    await settle(fixture);
    http.expectOne('/api/settings/tasks').flush([]);
    http.expectOne('/api/settings/models').flush([alpha, beta]);
  });

  it('sends the fallbacks in the order they were added, and offers neither the primary nor a duplicate', async () => {
    const { fixture, http, root } = await render(
      { taskName: 'extract', modelConfigId: 'c', fallbackModelConfigIds: [] },
      [alpha, beta, gamma],
    );
    const add = () => root.querySelector<HTMLSelectElement>('select[name="addFallback"]')!;
    const offered = () => [...add().options].map((o) => o.value);
    expect(offered()).toEqual(['', 'a', 'b']);

    await pick(fixture, add(), 'b');
    await pick(fixture, add(), 'a');
    expect(offered()).toEqual(['']);

    submit(root);
    const request = http.expectOne({ method: 'PUT', url: '/api/settings/tasks/extract' });
    expect(request.request.body).toEqual({
      modelConfigId: 'c',
      fallbackModelConfigIds: ['b', 'a'],
    });
    request.flush({});
    await settle(fixture);
    http.expectOne('/api/settings/tasks').flush([]);
    http.expectOne('/api/settings/models').flush([alpha, beta, gamma]);
  });

  it('moves and removes fallbacks, and keeps a retired fallback listed', async () => {
    const { fixture, http, root } = await render(
      { taskName: 'extract', modelConfigId: 'c', fallbackModelConfigIds: ['a', 'b', 'r'] },
      [alpha, beta, gamma, oldOne],
    );
    const items = () => [...root.querySelectorAll('[data-test="fallbacks"] li')];
    expect(items()[2]!.textContent).toContain('Old (retired)');
    const save = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save.disabled).toBe(true);

    const click = async (index: number, kind: string) => {
      items()[index]!.querySelector<HTMLButtonElement>(`[data-test="${kind}"]`)!.click();
      await settle(fixture);
    };
    const order = () => items().map((item) => item.textContent!.trim().split(/\s+/)[0]);
    await click(1, 'up');
    expect(order()).toEqual(['Beta', 'Alpha', 'Old']);
    await click(0, 'down');
    expect(order()).toEqual(['Alpha', 'Beta', 'Old']);
    await click(2, 'remove');
    expect(save.disabled).toBe(false);

    submit(root);
    const request = http.expectOne({ method: 'PUT', url: '/api/settings/tasks/extract' });
    expect(request.request.body.fallbackModelConfigIds).toEqual(['a', 'b']);
    request.flush({});
    await settle(fixture);
    http.expectOne('/api/settings/tasks').flush([]);
    http.expectOne('/api/settings/models').flush([alpha, beta, gamma, oldOne]);
  });

  it('offers no more fallbacks than the API takes', async () => {
    const more = ['d', 'e'].map((id) => model(id, id.toUpperCase()));
    const { fixture, root } = await render(
      { taskName: 'extract', modelConfigId: 'a', fallbackModelConfigIds: ['b', 'c'] },
      [alpha, beta, gamma, ...more],
    );
    const add = () => root.querySelector<HTMLSelectElement>('select[name="addFallback"]')!;
    expect(add().disabled).toBe(false);

    await pick(fixture, add(), 'd');
    expect(root.querySelectorAll('[data-test="fallbacks"] li')).toHaveLength(3);
    expect(add().disabled).toBe(true);

    // even when a choice gets through
    await pick(fixture, add(), 'e');
    expect(root.querySelectorAll('[data-test="fallbacks"] li')).toHaveLength(3);
  });

  it('saving one task keeps the unsaved changes of another', async () => {
    const task = (taskName: string): TaskModel => ({
      taskName,
      modelConfigId: 'a',
      fallbackModelConfigIds: [],
    });
    const { fixture, http, root } = await render([task('extract'), task('score')], [alpha, beta]);
    const primaries = () => root.querySelectorAll<HTMLSelectElement>('select[name="primary"]');
    await pick(fixture, primaries()[0]!, 'b');
    await pick(fixture, primaries()[1]!, 'b');

    submit(root);
    http
      .expectOne({ method: 'PUT', url: '/api/settings/tasks/extract' })
      .flush({ ...task('extract'), modelConfigId: 'b' });
    await settle(fixture);
    http
      .expectOne('/api/settings/tasks')
      .flush([{ ...task('extract'), modelConfigId: 'b' }, task('score')]);
    http.expectOne('/api/settings/models').flush([alpha, beta]);
    await settle(fixture);

    expect([...primaries()].map((select) => select.value)).toEqual(['b', 'b']);
  });
});
