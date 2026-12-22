import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ModelsPage } from './models.page';
import type { Model, Provider } from './settings-api';

const provider: Provider = {
  id: 'p1',
  name: 'ollama-host',
  kind: 'ollama',
  baseUrl: 'http://host.docker.internal:11434',
  apiKeyEnv: null,
  locality: 'local',
  apiKeyPresent: false,
};

const model: Model = {
  id: 'm1',
  providerId: 'p1',
  providerName: 'ollama-host',
  label: 'Llama local',
  status: 'active',
  currentRevision: {
    id: 'r1',
    modelId: 'llama3',
    structuredOutputMode: 'prompted',
    supportsSystemPrompt: true,
    contextTokens: 8000,
    maxOutputTokens: 2000,
    timeoutMs: 60000,
    maxConcurrency: 1,
    inputPriceMicrosPerMtok: 0,
    outputPriceMicrosPerMtok: 0,
    maxCostPerCallMicros: 0,
    monthlyBudgetMicros: null,
    malformedRetries: 2,
    settings: {},
  },
};

// Lets the promises of the page's requests resolve, then renders
async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  fixture.detectChanges();
}

async function render(current: Model = model) {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ModelsPage);
  fixture.detectChanges();
  http.expectOne('/api/settings/models').flush([current]);
  http.expectOne('/api/settings/providers').flush([provider]);
  http.expectOne('/api/settings/budgets').flush([]);
  await settle(fixture);
  return { fixture, http, root: fixture.nativeElement as HTMLElement };
}

describe('ModelsPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('lists the models', async () => {
    const { root } = await render();
    expect(root.textContent).toContain('Llama local');
  });

  it('shows the reason text after a failed connection test', async () => {
    const { fixture, http, root } = await render();

    root.querySelector<HTMLButtonElement>('button[data-test="test"]')!.click();
    http.expectOne({ method: 'POST', url: '/api/settings/models/m1/test' }).flush({
      ok: false,
      reason: 'unreachable',
      message:
        'Could not reach the model server at http://host.docker.internal:11434 (ECONNREFUSED)',
    });
    await settle(fixture);

    const result = root.querySelector('[data-test="result"]')!;
    expect(result.textContent).toContain('unreachable');
    expect(result.textContent).toContain('Could not reach the model server');
  });

  it('shows the budget_missing text the server sends, and the latency of a success', async () => {
    const { fixture, http, root } = await render();

    root.querySelector<HTMLButtonElement>('button[data-test="test"]')!.click();
    http.expectOne('/api/settings/models/m1/test').flush({
      ok: false,
      reason: 'other',
      message: 'Set a monthly budget for Llama local (or set its prices to 0)',
    });
    await settle(fixture);
    expect(root.querySelector('[data-test="result"]')!.textContent).toContain(
      'Set a monthly budget for Llama local (or set its prices to 0)',
    );

    root.querySelector<HTMLButtonElement>('button[data-test="test"]')!.click();
    http.expectOne('/api/settings/models/m1/test').flush({ ok: true, latencyMs: 42 });
    await settle(fixture);
    expect(root.querySelector('[data-test="result"]')!.textContent).toContain('42');
  });

  it('a test result belongs to the revision that was tested: a new one shows none', async () => {
    const { fixture, http, root } = await render();
    root.querySelector<HTMLButtonElement>('button[data-test="test"]')!.click();
    http.expectOne('/api/settings/models/m1/test').flush({ ok: true, latencyMs: 42 });
    await settle(fixture);
    expect(root.querySelector('[data-test="result"]')!.textContent).toContain('42');

    [...root.querySelectorAll('button')]
      .find((button) => button.textContent!.includes('New revision'))!
      .click();
    await settle(fixture);
    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const changed = { ...model, currentRevision: { ...model.currentRevision!, id: 'r2' } };
    http.expectOne('/api/settings/models/m1/revisions').flush(changed);
    await settle(fixture);
    http.expectOne('/api/settings/models').flush([changed]);
    http.expectOne('/api/settings/providers').flush([provider]);
    http.expectOne('/api/settings/budgets').flush([]);
    await settle(fixture);

    expect(root.querySelector('[data-test="result"]')).toBeNull();
  });

  it.each([
    ['contextTokens', '', 'Context tokens'],
    ['maxOutputTokens', '', 'Max output tokens'],
    ['timeoutMs', '', 'Timeout'],
    ['maxConcurrency', '', 'Max concurrency'],
    ['malformedRetries', '', 'Malformed-output retries'],
    ['malformedRetries', '1.5', 'Malformed-output retries'],
    ['temperature', 'warm', 'Temperature'],
  ])('refuses %s "%s" and names the field', async (name, value, label) => {
    const { fixture, http, root } = await render();
    const set = (field: string, to: string) => {
      root.querySelector<HTMLInputElement>(`[name="${field}"]`)!.value = to;
    };
    set('label', 'x');
    set('modelId', 'y');
    set(name, value);

    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(fixture);

    http.expectNone({ method: 'POST', url: '/api/settings/models' });
    expect(root.querySelector('[role="alert"]')!.textContent).toContain(label);
  });

  it('explains the tool_call mode next to the selector', async () => {
    const { root } = await render();
    expect(root.querySelector('[data-test="mode-note"]')!.textContent).toContain('Anthropic');
  });

  it('sends prices and budgets as USD micros when a model is added', async () => {
    const { fixture, http, root } = await render();
    const set = (name: string, value: string) => {
      root.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value;
    };
    set('label', 'Sonnet');
    set('modelId', 'claude-sonnet');
    set('inputUsdPerMtok', '3');
    set('outputUsdPerMtok', '15.5');
    set('maxCostPerCallUsd', '1');
    set('monthlyBudgetUsd', '25');

    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const request = http.expectOne({ method: 'POST', url: '/api/settings/models' });

    expect(request.request.body).toMatchObject({
      providerId: 'p1',
      label: 'Sonnet',
      revision: {
        modelId: 'claude-sonnet',
        inputPriceMicrosPerMtok: 3_000_000,
        outputPriceMicrosPerMtok: 15_500_000,
        maxCostPerCallMicros: 1_000_000,
        monthlyBudgetMicros: 25_000_000,
      },
    });
    request.flush(model);
    await settle(fixture);
    http.expectOne('/api/settings/models').flush([model]);
    http.expectOne('/api/settings/providers').flush([provider]);
    http.expectOne('/api/settings/budgets').flush([]);
  });

  it.each(['1,000', '25 USD', '-5', '1e303'])(
    'an amount that is not a number of dollars (%s) is refused, never sent as "no budget"',
    async (amount) => {
      const { fixture, http, root } = await render();
      root.querySelector<HTMLInputElement>('[name="label"]')!.value = 'Sonnet';
      root.querySelector<HTMLInputElement>('[name="modelId"]')!.value = 'claude-sonnet';
      root.querySelector<HTMLInputElement>('[name="monthlyBudgetUsd"]')!.value = amount;

      root
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await settle(fixture);

      http.expectNone({ method: 'POST', url: '/api/settings/models' });
      expect(root.querySelector('[role="alert"]')!.textContent).toContain('Monthly budget');
      // what was typed is still there to correct
      expect(root.querySelector<HTMLInputElement>('[name="label"]')!.value).toBe('Sonnet');
    },
  );

  it('a new revision keeps the generation settings the form has no field for', async () => {
    const tuned: Model = {
      ...model,
      currentRevision: {
        ...model.currentRevision!,
        settings: { temperature: 0.2, topP: 0.9, seed: 7 },
      },
    };
    const { fixture, http, root } = await render(tuned);

    const edit = [...root.querySelectorAll('button')].find((b) => b.textContent === 'New revision');
    edit!.click();
    await settle(fixture);
    root.querySelector<HTMLInputElement>('[name="timeoutMs"]')!.value = '90000';
    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const request = http.expectOne({ method: 'POST', url: '/api/settings/models/m1/revisions' });

    expect(request.request.body).toMatchObject({
      timeoutMs: 90000,
      settings: { temperature: 0.2, topP: 0.9, seed: 7 },
    });
    request.flush(tuned);
    await settle(fixture);
    http.expectOne('/api/settings/models').flush([tuned]);
    http.expectOne('/api/settings/providers').flush([provider]);
    http.expectOne('/api/settings/budgets').flush([]);
  });

  it('clearing the temperature drops it and still keeps the other settings', async () => {
    const tuned: Model = {
      ...model,
      currentRevision: {
        ...model.currentRevision!,
        settings: { temperature: 0.2, topP: 0.9 },
      },
    };
    const { fixture, http, root } = await render(tuned);

    [...root.querySelectorAll('button')].find((b) => b.textContent === 'New revision')!.click();
    await settle(fixture);
    root.querySelector<HTMLInputElement>('[name="temperature"]')!.value = '';
    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const request = http.expectOne({ method: 'POST', url: '/api/settings/models/m1/revisions' });

    expect(request.request.body.settings).toEqual({ topP: 0.9 });
    request.flush(tuned);
    await settle(fixture);
    http.expectOne('/api/settings/models').flush([tuned]);
    http.expectOne('/api/settings/providers').flush([provider]);
    http.expectOne('/api/settings/budgets').flush([]);
  });
});
