import { ConfirmButton } from '../shared/confirm-button';
import { errorText } from '../shared/error-text';
import { Component, inject, signal } from '@angular/core';
import {
  MAX_MALFORMED_RETRIES,
  MAX_MODEL_TIMEOUT_MS,
  SettingsApi,
  type Budget,
  type Model,
  type Provider,
  type RevisionInput,
  type StructuredOutputMode,
  type TestResult,
} from './settings-api';

const MICROS_PER_USD = 1_000_000;

// The form's values as the user types them: money in USD, the budget blank for "none"
type Draft = {
  editingId: string | null;
  providerId: string;
  label: string;
  modelId: string;
  mode: StructuredOutputMode;
  supportsSystemPrompt: boolean;
  contextTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
  maxConcurrency: number;
  inputUsdPerMtok: string;
  outputUsdPerMtok: string;
  maxCostPerCallUsd: string;
  monthlyBudgetUsd: string;
  malformedRetries: number;
  temperature: string;
  // The current revision's settings: the form edits only the temperature, the rest is carried over
  settings: RevisionInput['settings'];
};

const BLANK: Draft = {
  editingId: null,
  providerId: '',
  label: '',
  modelId: '',
  mode: 'native_schema',
  supportsSystemPrompt: true,
  contextTokens: 32000,
  maxOutputTokens: 4000,
  timeoutMs: 60000,
  maxConcurrency: 1,
  inputUsdPerMtok: '0',
  outputUsdPerMtok: '0',
  maxCostPerCallUsd: '0',
  monthlyBudgetUsd: '',
  malformedRetries: 2,
  temperature: '',
  settings: {},
};

const usd = (micros: number) => String(micros / MICROS_PER_USD);

// NaN or Infinity would reach the API as null, which for the budget means "none"
function toMicros(value: string, field: string): number {
  const amount = Number(value);
  const micros = Math.round(amount * MICROS_PER_USD);
  if (value === '' || !Number.isSafeInteger(micros) || amount < 0) {
    throw new Error(`${field}: enter an amount in USD, such as 25 or 0.5`);
  }
  return micros;
}

// A cleared field, or one the browser can't read as a number, is '' here, and Number('') is 0
function toCount(value: string, field: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${field}: enter a whole number`);
  }
  return Number(value);
}

function toTemperature(value: string): number {
  const temperature = Number(value);
  if (!Number.isFinite(temperature)) {
    throw new Error('Temperature: enter a number, such as 0.2, or leave it blank');
  }
  return temperature;
}

function draftOf(model: Model): Draft {
  const rev = model.currentRevision;
  if (rev === null) {
    return { ...BLANK, editingId: model.id, providerId: model.providerId, label: model.label };
  }
  return {
    editingId: model.id,
    providerId: model.providerId,
    label: model.label,
    modelId: rev.modelId,
    mode: rev.structuredOutputMode,
    supportsSystemPrompt: rev.supportsSystemPrompt,
    contextTokens: rev.contextTokens,
    maxOutputTokens: rev.maxOutputTokens,
    timeoutMs: rev.timeoutMs,
    maxConcurrency: rev.maxConcurrency,
    inputUsdPerMtok: usd(rev.inputPriceMicrosPerMtok),
    outputUsdPerMtok: usd(rev.outputPriceMicrosPerMtok),
    maxCostPerCallUsd: usd(rev.maxCostPerCallMicros),
    monthlyBudgetUsd: rev.monthlyBudgetMicros === null ? '' : usd(rev.monthlyBudgetMicros),
    malformedRetries: rev.malformedRetries,
    temperature: rev.settings.temperature === undefined ? '' : String(rev.settings.temperature),
    settings: rev.settings,
  };
}

function revisionOf(form: FormData, carried: RevisionInput['settings']): RevisionInput {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const temperature = text('temperature');
  const settings = { ...carried };
  delete settings.temperature;
  return {
    modelId: text('modelId'),
    structuredOutputMode: text('mode') as StructuredOutputMode,
    supportsSystemPrompt: form.get('supportsSystemPrompt') === 'on',
    contextTokens: toCount(text('contextTokens'), 'Context tokens'),
    maxOutputTokens: toCount(text('maxOutputTokens'), 'Max output tokens'),
    timeoutMs: toCount(text('timeoutMs'), 'Timeout'),
    maxConcurrency: toCount(text('maxConcurrency'), 'Max concurrency'),
    inputPriceMicrosPerMtok: toMicros(text('inputUsdPerMtok'), 'Input price'),
    outputPriceMicrosPerMtok: toMicros(text('outputUsdPerMtok'), 'Output price'),
    maxCostPerCallMicros: toMicros(text('maxCostPerCallUsd'), 'Max cost per call'),
    monthlyBudgetMicros:
      text('monthlyBudgetUsd') === '' ? null : toMicros(text('monthlyBudgetUsd'), 'Monthly budget'),
    malformedRetries: toCount(text('malformedRetries'), 'Malformed-output retries'),
    settings:
      temperature === '' ? settings : { ...settings, temperature: toTemperature(temperature) },
  };
}

@Component({
  selector: 'app-models-page',
  imports: [ConfirmButton],
  // the actions of a row stand in a line: the table scrolls, so they need not stack on a phone
  styles: `
    td:last-child {
      white-space: nowrap;
    }
    [data-test='result'] {
      white-space: normal;
    }
  `,
  template: `
    <h1>Models</h1>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }

    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>Label</th>
            <th>Provider</th>
            <th>Model</th>
            <th>Mode</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          @for (m of models(); track m.id) {
            <tr>
              <td>{{ m.label }}</td>
              <td>{{ m.providerName }}</td>
              <td>{{ m.currentRevision?.modelId }}</td>
              <td>{{ m.currentRevision?.structuredOutputMode }}</td>
              <td>{{ m.status }}</td>
              <td>
                <button type="button" data-test="test" (click)="test(m)">Test connection</button>
                <button type="button" (click)="edit(m)">New revision</button>
                @if (m.status === 'active') {
                  <app-confirm-button
                    label="Retire"
                    question="Retire this model?"
                    (confirmed)="retire(m)"
                  />
                }
                @if (results()[testedAs(m)]; as r) {
                  <div data-test="result">
                    @if (r === 'testing') {
                      Testing...
                    } @else if (r.ok) {
                      OK ({{ r.latencyMs }} ms)
                    } @else {
                      Failed ({{ r.reason }}): {{ r.message }}
                    }
                  </div>
                }
              </td>
            </tr>
          } @empty {
            <tr>
              <td colspan="6">No models yet.</td>
            </tr>
          }
        </tbody>
      </table>
    </div>

    <h2 class="ruled">
      {{ draft().editingId === null ? 'Add a model' : 'New revision of ' + draft().label }}
    </h2>
    @for (version of [formVersion()]; track version) {
      <form class="fields" (submit)="save($event)">
        @if (draft().editingId === null) {
          <label>
            Provider
            <select name="providerId" required>
              @for (p of providers(); track p.id) {
                <option [value]="p.id" [selected]="p.id === draft().providerId">
                  {{ p.name }}
                </option>
              }
            </select>
          </label>
          <label> Label <input name="label" required [value]="draft().label" /> </label>
        }
        <label> Model id <input name="modelId" required [value]="draft().modelId" /> </label>
        <label>
          Structured output
          <select name="mode">
            @for (mode of modes; track mode) {
              <option [value]="mode" [selected]="mode === draft().mode">{{ mode }}</option>
            }
          </select>
        </label>
        <p data-test="mode-note" class="note wide">
          native_schema asks the provider to enforce the schema. tool_call: Anthropic gets it as a
          tool, an OpenAI-compatible server gets it in the prompt and is asked for JSON, and every
          other provider is asked for a structured object its own way. prompted puts the JSON Schema
          in the prompt and parses the reply.
        </p>
        <label class="check wide">
          <input
            type="checkbox"
            name="supportsSystemPrompt"
            [checked]="draft().supportsSystemPrompt"
          />
          Supports a system prompt
        </label>
        <label>
          Context tokens
          <input type="number" name="contextTokens" min="1" [value]="draft().contextTokens" />
        </label>
        <label>
          Max output tokens
          <input type="number" name="maxOutputTokens" min="1" [value]="draft().maxOutputTokens" />
        </label>
        <label>
          Timeout (ms)
          <input
            type="number"
            name="timeoutMs"
            min="1000"
            [max]="maxTimeoutMs"
            [value]="draft().timeoutMs"
          />
        </label>
        <label>
          Max concurrency
          <input type="number" name="maxConcurrency" min="1" [value]="draft().maxConcurrency" />
        </label>
        <label>
          Input price (USD per million tokens)
          <input name="inputUsdPerMtok" [value]="draft().inputUsdPerMtok" />
        </label>
        <label>
          Output price (USD per million tokens)
          <input name="outputUsdPerMtok" [value]="draft().outputUsdPerMtok" />
        </label>
        <label>
          Max cost per call (USD)
          <input name="maxCostPerCallUsd" [value]="draft().maxCostPerCallUsd" />
        </label>
        <label>
          Monthly budget (USD, blank for none)
          <input name="monthlyBudgetUsd" [value]="draft().monthlyBudgetUsd" />
        </label>
        <label>
          Malformed-output retries
          <input
            type="number"
            name="malformedRetries"
            min="0"
            [max]="maxRetries"
            [value]="draft().malformedRetries"
          />
        </label>
        <label>
          Temperature (blank for the default)
          <input name="temperature" [value]="draft().temperature" />
        </label>
        <div class="actions wide">
          <button type="submit" class="primary">
            {{ draft().editingId === null ? 'Add model' : 'Save revision' }}
          </button>
          @if (draft().editingId !== null) {
            <button type="button" (click)="resetForm()">Cancel</button>
          }
        </div>
      </form>
    }

    <h2 class="ruled">Budgets, {{ budgets()[0]?.period }}</h2>
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th>Limit (USD)</th>
            <th>Spent</th>
            <th>Reserved</th>
            <th>Billing unknown</th>
          </tr>
        </thead>
        <tbody>
          @for (b of budgets(); track b.modelConfigId) {
            <tr>
              <td>{{ b.label }}</td>
              <td>{{ b.limitMicros === null ? 'none' : usd(b.limitMicros) }}</td>
              <td>{{ usd(b.spentMicros) }}</td>
              <td>{{ usd(b.reservedMicros) }}</td>
              <td>{{ b.possiblyBilledCalls }}</td>
            </tr>
          } @empty {
            <tr>
              <td colspan="5">No budgets yet.</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
export class ModelsPage {
  private readonly api = inject(SettingsApi);

  protected readonly modes: StructuredOutputMode[] = ['native_schema', 'tool_call', 'prompted'];
  protected readonly usd = usd;
  protected readonly maxTimeoutMs = MAX_MODEL_TIMEOUT_MS;
  protected readonly maxRetries = MAX_MALFORMED_RETRIES;
  protected readonly models = signal<Model[]>([]);
  protected readonly providers = signal<Provider[]>([]);
  protected readonly budgets = signal<Budget[]>([]);
  // by revision, so a result is never shown next to a configuration that was not tested
  protected readonly results = signal<Record<string, TestResult | 'testing'>>({});
  protected readonly error = signal<string | null>(null);
  protected readonly draft = signal<Draft>(BLANK);
  // changing it rebuilds the form, so its inputs take the values of a new draft
  protected readonly formVersion = signal(0);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [models, providers, budgets] = await Promise.all([
        this.api.models(),
        this.api.providers(),
        this.api.budgets(),
      ]);
      this.models.set(models);
      this.providers.set(providers);
      this.budgets.set(budgets);
      this.draft.update((d) =>
        d.providerId === '' ? { ...d, providerId: providers[0]?.id ?? '' } : d,
      );
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  protected testedAs(model: Model): string {
    return model.currentRevision?.id ?? model.id;
  }

  protected async test(model: Model): Promise<void> {
    const key = this.testedAs(model);
    this.results.update((r) => ({ ...r, [key]: 'testing' }));
    try {
      const result = await this.api.test(model.id);
      this.results.update((r) => ({ ...r, [key]: result }));
    } catch (error) {
      this.results.update((r) => ({
        ...r,
        [key]: { ok: false, reason: 'other', message: errorText(error) },
      }));
    }
  }

  protected edit(model: Model): void {
    this.draft.set(draftOf(model));
    this.formVersion.update((v) => v + 1);
  }

  protected resetForm(): void {
    this.draft.set({ ...BLANK, providerId: this.providers()[0]?.id ?? '' });
    this.formVersion.update((v) => v + 1);
  }

  protected async retire(model: Model): Promise<void> {
    await this.run(() => this.api.retire(model.id));
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    const { editingId, settings } = this.draft();
    await this.run(async () => {
      const revision = revisionOf(form, settings);
      if (editingId === null) {
        await this.api.createModel({
          providerId: String(form.get('providerId')),
          label: String(form.get('label') ?? '').trim(),
          revision,
        });
      } else {
        await this.api.addRevision(editingId, revision);
      }
      this.resetForm();
    });
  }

  // Runs a change, then reloads the lists; a failure is shown, not thrown
  private async run(change: () => Promise<unknown>): Promise<void> {
    this.error.set(null);
    try {
      await change();
    } catch (error) {
      this.error.set(errorText(error));
      return;
    }
    await this.load();
  }
}
