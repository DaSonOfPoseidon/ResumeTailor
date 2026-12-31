import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { NewApplicationPage } from './new.page';

const models = [
  { id: 'big', providerId: 'cloud', providerName: 'Cloud', label: 'Big', status: 'active' },
  { id: 'spare', providerId: 'cloud', providerName: 'Cloud', label: 'Spare', status: 'active' },
  { id: 'old', providerId: 'cloud', providerName: 'Cloud', label: 'Old', status: 'retired' },
  { id: 'home', providerId: 'lan', providerName: 'Home', label: 'Small', status: 'active' },
];
const providers = [
  { id: 'cloud', locality: 'external' },
  { id: 'lan', locality: 'local' },
];
const task = (taskName: string, modelConfigId: string | null, fallbacks: string[] = []) => ({
  taskName,
  modelConfigId,
  fallbackModelConfigIds: fallbacks,
});
const assigned = [
  task('posting_analysis', 'big', ['old', 'home', 'spare']),
  task('requirement_sorting', 'spare'),
  task('fit_assessment', 'home', ['big']),
];

async function open(tasks = assigned) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([
        { path: 'applications/new', component: NewApplicationPage },
        { path: '**', children: [] },
      ]),
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  const harness = await RouterTestingHarness.create('/applications/new');
  const root = harness.routeNativeElement!;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const button = () => root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const answerModels = async () => {
    http.expectOne('/api/settings/tasks').flush(tasks);
    http.expectOne('/api/settings/models').flush(models);
    http.expectOne('/api/settings/providers').flush(providers);
    await settle();
  };
  const fill = (text: string, url = '') => {
    root.querySelector('textarea')!.value = text;
    root.querySelector<HTMLInputElement>('[name="url"]')!.value = url;
  };
  const submit = async () => {
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };
  const note = () => root.querySelector('app-model-note')!.textContent!.replace(/\s+/g, ' ');
  return { http, root, settle, button, answerModels, fill, submit, note };
}

describe('NewApplicationPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('sends nothing before the models are named, which also gets the cookie', async () => {
    const { http, button, fill, submit, answerModels, note } = await open();
    fill('A posting');
    expect(button().disabled).toBe(true);
    await submit();
    http.expectNone('/api/applications');
    await answerModels();
    expect(button().disabled).toBe(false);
    expect(note()).toContain(
      'To read the posting, its text is sent to Big (Cloud), or if that does not work Spare (Cloud), outside your network.',
    );
    expect(note()).toContain(
      'To sort the requirements, their words are sent to Spare (Cloud), outside your network.',
    );
    // a local model comes first here, so the outside one is only used after a question
    expect(note()).toContain(
      'A model on your network compares your approved facts with the requirements. They go to an outside model only if you approve that.',
    );
    expect(note()).not.toContain('Old');
  });

  it('does not offer to send what no model is set to read', async () => {
    const { button, answerModels, note, root } = await open([
      task('posting_analysis', null),
      task('fit_assessment', 'old'),
    ]);
    await answerModels();
    expect(button().disabled).toBe(true);
    expect(note()).toContain('No model is set to read the posting.');
    expect(note()).toContain('No model is set to compare your facts.');
    expect(root.querySelector('app-model-note a')!.getAttribute('href')).toBe('/settings/tasks');
  });

  it('does not offer to send what no model is set to sort', async () => {
    const { button, answerModels, note } = await open(
      assigned.map((entry) =>
        entry.taskName === 'requirement_sorting' ? task('requirement_sorting', null) : entry,
      ),
    );
    await answerModels();
    expect(button().disabled).toBe(true);
    expect(note()).toContain('No model is set to sort the requirements.');
  });

  it('asks again when the names could not be loaded', async () => {
    const { http, button, root, settle, answerModels } = await open();
    http.expectOne('/api/settings/tasks').error(new ProgressEvent('error'));
    http.expectOne('/api/settings/models');
    http.expectOne('/api/settings/providers');
    await settle();
    expect(button().disabled).toBe(true);
    root.querySelector<HTMLButtonElement>('app-model-note button')!.click();
    await answerModels();
    expect(button().disabled).toBe(false);
  });

  it('sends the posting once, and goes to its analysis', async () => {
    const { http, fill, submit, answerModels, settle } = await open();
    await answerModels();
    fill('A posting', ' https://jobs.example.com/1 ');
    await submit();
    await submit();
    const request = http.expectOne('/api/applications');
    expect(request.request.body).toEqual({
      text: 'A posting',
      url: 'https://jobs.example.com/1',
    });
    request.flush({ applicationId: 'a9', runId: 'run-1' });
    await settle();
    expect(TestBed.inject(Router).url).toBe('/applications/a9');
  });

  it('keeps the text after an error', async () => {
    const { http, fill, submit, answerModels, settle, root, button } = await open();
    await answerModels();
    fill('A long posting');
    await submit();
    const request = http.expectOne('/api/applications');
    expect(request.request.body).toEqual({ text: 'A long posting', url: null });
    request.flush({ message: 'Too long' }, { status: 422, statusText: 'Unprocessable' });
    await settle();
    expect(root.querySelector('[role="alert"]')!.textContent).toBe('Too long');
    expect(root.querySelector('textarea')!.value).toBe('A long posting');
    expect(button().disabled).toBe(false);
  });

  it('stays where the user went while the posting was saved', async () => {
    const { http, fill, submit, answerModels, settle } = await open();
    await answerModels();
    fill('A posting');
    await submit();
    await TestBed.inject(Router).navigateByUrl('/facts');
    http.expectOne('/api/applications').flush({ applicationId: 'a9', runId: 'run-1' });
    await settle();
    expect(TestBed.inject(Router).url).toBe('/facts');
  });
});
