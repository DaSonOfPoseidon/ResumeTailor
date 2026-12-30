import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AwaitingUserReason, RunResponse } from '@resumetailor/shared';
import { firstValueFrom } from 'rxjs';
import { SettingsApi } from '../settings/settings-api';
import { errorText } from './error-text';

const POLL_MS = 1_500;
const ENDED: readonly RunResponse['status'][] = ['succeeded', 'failed', 'cancelled'];
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

// The models that a question names
function modelIds(reason: AwaitingUserReason | null): string[] {
  if (reason === null || reason.kind === 'permanent_error') {
    return [];
  }
  return reason.kind === 'external_fallback_approval'
    ? [reason.fromModelConfigId, reason.toModelConfigId]
    : [reason.modelConfigId];
}

// Follows a workflow run until it ends, and asks the user what the run waits for
@Component({
  selector: 'app-run-status',
  imports: [RouterLink],
  template: `
    @if (failed() ?? error(); as message) {
      <p role="alert" class="error">{{ message }}</p>
    }
    @if (run(); as r) {
      <p role="status" data-test="run-state" class="state">
        <span [class.highlight]="r.status === 'awaiting_user'">{{ stateText(r) }}</span>
      </p>
      @if (r.status === 'awaiting_user' && r.awaiting; as reason) {
        <section class="ask" data-test="run-question">
          @if (reason.kind === 'external_fallback_approval') {
            <p>
              {{ modelName(reason.fromModelConfigId) }} did not work. You can use
              <strong>{{ modelName(reason.toModelConfigId) }}</strong> instead, which is not on your
              network. This is all it would get:
            </p>
            <!-- one line each: whitespace inside pre is shown -->
            @if (reason.preview.system) {
              <h3>Instructions</h3>
              <pre data-test="preview-system" tabindex="0">{{ reason.preview.system }}</pre>
            }
            <h3>Your data</h3>
            <pre data-test="preview-prompt" tabindex="0">{{ reason.preview.prompt }}</pre>
          } @else {
            <p>{{ reasonText(reason) }}</p>
            <p><a routerLink="/settings/models">Open the model settings</a></p>
          }
          @if (reason.kind === 'external_fallback_approval' && !labels()[reason.toModelConfigId]) {
            <p class="note">The model's name could not be loaded. Trying again.</p>
          }
          @if (reason.kind === 'external_fallback_approval' && !reason.toModelConfigRevisionId) {
            <p class="note">This question is from before an update. Cancel it and start again.</p>
          }
          <div class="actions">
            @if (reason.kind === 'external_fallback_approval') {
              @if (reason.toModelConfigRevisionId; as revision) {
                <button
                  type="button"
                  class="primary"
                  data-test="approve"
                  [disabled]="busy() || !labels()[reason.toModelConfigId]"
                  (click)="resume(revision)"
                >
                  Send this to {{ modelName(reason.toModelConfigId) }}
                </button>
              }
            } @else {
              <button
                type="button"
                class="primary"
                data-test="retry"
                [disabled]="busy()"
                (click)="resume()"
              >
                Try again
              </button>
            }
            <button type="button" data-test="cancel" [disabled]="busy()" (click)="cancel()">
              Cancel
            </button>
          </div>
        </section>
      } @else if (r.status === 'queued' || r.status === 'running') {
        <button type="button" data-test="cancel" [disabled]="busy()" (click)="cancel()">
          Cancel
        </button>
      }
    }
  `,
  styles: `
    .state {
      font-size: var(--step-1);
      font-weight: 600;
    }
    // a question that waits, ruled like a row that does
    .ask {
      border-left: 3px dashed var(--waiting);
      padding-left: var(--space-3);
    }
    pre {
      max-height: 20rem;
      overflow: auto;
      padding: var(--space-2);
      border-radius: 6px;
      background: var(--raised);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `,
})
export class RunStatus {
  private readonly http = inject(HttpClient);
  private readonly settings = inject(SettingsApi);

  readonly runId = input.required<string>();
  readonly ended = output<RunResponse['status']>();
  // each answer about a run that goes on, for a page that shows what it has done so far
  readonly polled = output<void>();

  protected readonly run = signal<RunResponse | null>(null);
  protected readonly error = signal<string | null>(null);
  // why the last answer of the user did not work: it stays until the next one
  protected readonly failed = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly labels = signal<Record<string, string>>({});
  private timer: ReturnType<typeof setTimeout> | undefined;
  // counts what was started, so an answer to an older request changes nothing
  private turn = 0;
  private destroyed = false;

  constructor() {
    effect(() => {
      this.runId();
      untracked(() => {
        this.run.set(null);
        this.failed.set(null);
        void this.poll();
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.turn += 1;
      clearTimeout(this.timer);
    });
  }

  protected stateText(run: RunResponse): string {
    switch (run.status) {
      case 'queued':
      case 'running':
        return 'Working on it. This can take a few minutes.';
      case 'awaiting_user':
        return 'This needs your decision.';
      case 'succeeded':
        return 'Done.';
      case 'cancelled':
        return 'Cancelled.';
      case 'failed':
        return `This did not work: ${run.steps.find((step) => step.error !== null)?.error ?? 'no reason was given'}`;
    }
  }

  protected modelName(id: string): string {
    return this.labels()[id] ?? 'another model';
  }

  protected reasonText(
    reason: Exclude<AwaitingUserReason, { kind: 'external_fallback_approval' }>,
  ): string {
    switch (reason.kind) {
      case 'budget_exceeded':
        return `This call could cost ${dollars(reason.estimateMicros)}, and ${this.modelName(reason.modelConfigId)} has ${dollars(reason.remainingMicros)} left this month. Raise its monthly budget, or choose another model.`;
      case 'budget_missing':
        return `${this.modelName(reason.modelConfigId)} costs money and has no monthly budget. Set one, or choose another model.`;
      case 'call_cost_limit':
        return `This call could cost ${dollars(reason.estimateMicros)}. The limit for one call of ${this.modelName(reason.modelConfigId)} is ${dollars(reason.limitMicros)}. Raise the limit, or choose another model.`;
      case 'context_too_large':
        return `This text is too long for ${this.modelName(reason.modelConfigId)}: about ${reason.estimatedTokens} tokens, and ${reason.availableTokens} fit. Choose a model with a larger context.`;
      case 'permanent_error':
        return reason.message;
    }
  }

  protected resume(approveExternalRevisionId?: string): Promise<void> {
    return this.act('resume', approveExternalRevisionId ? { approveExternalRevisionId } : {});
  }

  protected cancel(): Promise<void> {
    return this.act('cancel', {});
  }

  private async act(action: 'resume' | 'cancel', body: object): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.http.post(`/api/runs/${this.runId()}/${action}`, body));
    } catch (error) {
      this.failed.set(errorText(error));
    }
    await this.poll();
    this.busy.set(false);
  }

  private async poll(): Promise<void> {
    clearTimeout(this.timer);
    // an answer can still be on its way when the page is left
    if (this.destroyed) {
      return;
    }
    const turn = ++this.turn;
    let again: boolean;
    try {
      const run = await firstValueFrom(this.http.get<RunResponse>(`/api/runs/${this.runId()}`));
      if (turn !== this.turn) {
        return;
      }
      this.error.set(null);
      if (run.status === 'awaiting_user') {
        await this.loadLabels(run.awaiting);
        if (turn !== this.turn) {
          return;
        }
      }
      this.run.set(run);
      // a run that waits for the user moves only when they answer, here or in another tab
      again = !ENDED.includes(run.status);
      if (again) {
        this.polled.emit();
      } else {
        this.ended.emit(run.status);
      }
    } catch (error) {
      if (turn !== this.turn) {
        return;
      }
      this.error.set(errorText(error));
      again = !(error instanceof HttpErrorResponse && [400, 404].includes(error.status));
    }
    if (again) {
      this.timer = setTimeout(() => void this.poll(), POLL_MS);
    }
  }

  // The names are a help, so the question is shown without them if they can't be loaded
  private async loadLabels(reason: AwaitingUserReason | null): Promise<void> {
    const needed = modelIds(reason);
    if (needed.every((id) => this.labels()[id] !== undefined)) {
      return;
    }
    try {
      const models = await this.settings.models();
      this.labels.set(
        Object.fromEntries(models.map((m) => [m.id, `${m.label} (${m.providerName})`])),
      );
    } catch {
      // asked again with the next poll
    }
  }
}
