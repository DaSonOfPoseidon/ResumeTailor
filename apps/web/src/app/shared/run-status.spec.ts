import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { RunResponse } from '@resumetailor/shared';
import { RunStatus } from './run-status';

const run = (part: Partial<RunResponse>): RunResponse => ({
  id: 'r',
  kind: 'import',
  subjectId: null,
  status: 'running',
  awaiting: null,
  steps: [],
  ...part,
});
const models = [
  { id: 'local-1', label: 'Small', providerName: 'host' },
  { id: 'ext-1', label: 'Large', providerName: 'cloud' },
];

function open() {
  vi.useFakeTimers();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(RunStatus);
  fixture.componentRef.setInput('runId', 'r');
  const ended: string[] = [];
  fixture.componentInstance.ended.subscribe((status) => ended.push(status));
  fixture.detectChanges();
  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const answer = async (part: Partial<RunResponse>) => {
    http.expectOne('/api/runs/r').flush(run(part));
    await tick();
    http.match('/api/settings/models').forEach((req) => req.flush(models));
    await tick();
  };
  const root = fixture.nativeElement as HTMLElement;
  const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-test="${name}"]`);
  return { http, fixture, ended, tick, answer, root, button };
}

describe('RunStatus', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    vi.useRealTimers();
  });

  it('asks again until the run ends, also after a failed request', async () => {
    const { http, tick, answer, ended, root } = open();
    await answer({ status: 'queued' });
    expect(root.textContent).toContain('Working on it');
    await tick(1_500);
    http.expectOne('/api/runs/r').flush(null, { status: 502, statusText: 'Bad gateway' });
    await tick(1_500);
    expect(root.querySelector('[role="alert"]')).not.toBeNull();
    await answer({ status: 'succeeded' });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(ended).toEqual(['succeeded']);
    await tick(10_000);
    http.expectNone('/api/runs/r');
  });

  it('shows exactly what an external model would get, and sends nothing until it is approved', async () => {
    const { http, tick, answer, root, button } = open();
    const preview = {
      system: 'Rules:\n  <b>copy</b>',
      prompt: '  <resume>\n[[CONTACT_NAME]]\n</resume>',
    };
    await answer({
      status: 'awaiting_user',
      awaiting: {
        kind: 'external_fallback_approval',
        fromModelConfigId: 'local-1',
        toModelConfigId: 'ext-1',
        toModelConfigRevisionId: 'ext-1-rev-2',
        preview,
      },
    });
    const text = (name: string) => root.querySelector(`[data-test="${name}"]`)!.textContent;
    expect(text('preview-system')).toBe(preview.system);
    expect(text('preview-prompt')).toBe(preview.prompt);
    expect(button('approve')!.textContent).toContain('Send this to Large (cloud)');
    http.expectNone({ method: 'POST', url: '/api/runs/r/resume' });

    button('approve')!.click();
    await tick();
    const resume = http.expectOne('/api/runs/r/resume');
    expect(resume.request.body).toEqual({ approveExternalRevisionId: 'ext-1-rev-2' });
    resume.flush(null);
    await tick();
    await answer({ status: 'running' });
    expect(button('approve')).toBeNull();
  });

  it('approves no external model before its name is known', async () => {
    const { http, tick, root, button } = open();
    const waiting = run({
      status: 'awaiting_user',
      awaiting: {
        kind: 'external_fallback_approval',
        fromModelConfigId: 'local-1',
        toModelConfigId: 'ext-1',
        toModelConfigRevisionId: 'ext-1-rev-2',
        preview: { prompt: 'text' },
      },
    });
    http.expectOne('/api/runs/r').flush(waiting);
    await tick();
    // a list from before the model was added
    http.expectOne('/api/settings/models').flush(models.slice(0, 1));
    await tick();
    expect(button('approve')!.disabled).toBe(true);
    expect(root.textContent).toContain('name could not be loaded');
    await tick(1_500);
    http.expectOne('/api/runs/r').flush(waiting);
    await tick();
    http.expectOne('/api/settings/models').flush(models);
    await tick();
    expect(button('approve')!.disabled).toBe(false);
    expect(button('approve')!.textContent).toContain('Large (cloud)');
  });

  it('offers only to cancel a question from before approvals named a revision', async () => {
    const { tick, answer, root, button, http } = open();
    await answer({
      status: 'awaiting_user',
      awaiting: {
        kind: 'external_fallback_approval',
        fromModelConfigId: 'local-1',
        toModelConfigId: 'ext-1',
        preview: { prompt: 'text' },
      },
    });
    expect(button('approve')).toBeNull();
    expect(button('retry')).toBeNull();
    expect(root.textContent).toContain('Cancel it and start again');
    button('cancel')!.click();
    await tick();
    http.expectOne('/api/runs/r/cancel').flush(null);
    await tick();
    await answer({ status: 'cancelled' });
  });

  it.each([
    [
      {
        kind: 'budget_exceeded',
        modelConfigId: 'ext-1',
        estimateMicros: 20_000,
        remainingMicros: 500,
      },
      '$0.0200',
    ],
    [{ kind: 'budget_missing', modelConfigId: 'ext-1' }, 'no monthly budget'],
    [
      { kind: 'call_cost_limit', modelConfigId: 'ext-1', estimateMicros: 1, limitMicros: 0 },
      'limit for one call',
    ],
    [
      { kind: 'context_too_large', modelConfigId: 'ext-1', estimatedTokens: 9, availableTokens: 5 },
      'too long for Large (cloud)',
    ],
    [{ kind: 'permanent_error', message: 'It broke' }, 'It broke'],
  ] as const)('explains %o and lets the user try again', async (awaiting, expected) => {
    const { http, tick, answer, root, button } = open();
    await answer({ status: 'awaiting_user', awaiting });
    expect(root.querySelector('[data-test="run-question"]')!.textContent).toContain(expected);
    button('retry')!.click();
    await tick();
    const resume = http.expectOne('/api/runs/r/resume');
    expect(resume.request.body).toEqual({});
    resume.flush({ message: 'This run is not waiting for you' }, { status: 409, statusText: 'No' });
    await tick();
    await answer({ status: 'running' });
    // it is still there after the next poll
    await tick(1_500);
    await answer({ status: 'running' });
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('not waiting');
  });

  it('starts no new requests when the page was left before an answer arrived', async () => {
    const { http, tick, answer, button, fixture } = open();
    await answer({ status: 'awaiting_user', awaiting: { kind: 'permanent_error', message: 'No' } });
    button('retry')!.click();
    await tick();
    const resume = http.expectOne('/api/runs/r/resume');
    fixture.destroy();
    resume.flush(null);
    await vi.advanceTimersByTimeAsync(10_000);
    http.expectNone('/api/runs/r');
  });

  it('cancels, and asks nothing more once it is gone', async () => {
    const { http, tick, answer, button, fixture, ended } = open();
    await answer({ status: 'running' });
    button('cancel')!.click();
    await tick();
    http.expectOne('/api/runs/r/cancel').flush(null);
    await tick();
    await answer({ status: 'cancelled' });
    expect(ended).toEqual(['cancelled']);
    fixture.destroy();
    await tick(10_000);
  });
});
