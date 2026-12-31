import { errorText } from '../shared/error-text';
import { Component, inject, signal } from '@angular/core';
import { MAX_FALLBACK_MODELS, SettingsApi, type Model, type TaskModel } from './settings-api';

// What a task's form holds before it is saved; '' is "no primary yet"
type Draft = { primary: string; fallbacks: string[] };

@Component({
  selector: 'app-tasks-page',
  template: `
    <h1>Task models</h1>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @for (task of tasks(); track task.taskName) {
      @let draft = draftOf(task.taskName);
      <form (submit)="save($event, task.taskName)">
        <h2 class="ruled">{{ task.taskName }}</h2>
        <label>
          Primary model
          <select name="primary" #primary (change)="setPrimary(task.taskName, primary.value)">
            @if (draft.primary === '') {
              <option value="" selected>Choose a model</option>
            }
            @for (m of primaryChoices(draft); track m.id) {
              <option [value]="m.id" [selected]="m.id === draft.primary">
                {{ labelOf(m) }}
              </option>
            }
          </select>
        </label>
        <p>Fallbacks, tried in this order</p>
        <ol data-test="fallbacks">
          @for (id of draft.fallbacks; track id; let i = $index; let last = $last) {
            <li>
              {{ labelById(id) }}
              <button
                type="button"
                class="plain"
                data-test="up"
                [disabled]="i === 0"
                (click)="move(task.taskName, i, -1)"
              >
                Up
              </button>
              <button
                type="button"
                class="plain"
                data-test="down"
                [disabled]="last"
                (click)="move(task.taskName, i, 1)"
              >
                Down
              </button>
              <button
                type="button"
                class="plain"
                data-test="remove"
                (click)="removeFallback(task.taskName, i)"
              >
                Remove
              </button>
            </li>
          } @empty {
            <li class="none">None</li>
          }
        </ol>
        <label>
          Add a fallback (at most {{ maxFallbacks }})
          <select
            name="addFallback"
            [disabled]="draft.fallbacks.length >= maxFallbacks"
            #add
            (change)="addFallback(task.taskName, add.value); add.value = ''"
          >
            <option value="" selected>Choose a model</option>
            @for (m of fallbackChoices(draft); track m.id) {
              <option [value]="m.id">{{ labelOf(m) }}</option>
            }
          </select>
        </label>
        @if (usesRetired(draft)) {
          <p data-test="retired-note" class="note">
            Replace or remove the retired models to save this task.
          </p>
        }
        <button type="submit" [disabled]="!canSave(draft)">Save</button>
      </form>
    } @empty {
      <p>No tasks.</p>
    }
  `,
  styles: `
    form {
      margin-bottom: var(--space-4);
    }
    p {
      margin: 0 0 var(--space-1);
    }
    ol {
      padding-left: var(--space-3);
      margin: 0 0 var(--space-3);
    }
    // a list with nothing in it has nothing to number
    .none {
      list-style: none;
      margin-left: calc(-1 * var(--space-3));
    }
  `,
})
export class TasksPage {
  private readonly api = inject(SettingsApi);
  protected readonly maxFallbacks = MAX_FALLBACK_MODELS;

  protected readonly tasks = signal<TaskModel[]>([]);
  protected readonly models = signal<Model[]>([]);
  protected readonly drafts = signal<Record<string, Draft>>({});
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  protected draftOf(taskName: string): Draft {
    return this.drafts()[taskName] ?? { primary: '', fallbacks: [] };
  }

  protected labelOf(model: Model): string {
    return model.status === 'retired' ? `${model.label} (retired)` : model.label;
  }

  protected labelById(id: string): string {
    const model = this.models().find((m) => m.id === id);
    return model === undefined ? id : this.labelOf(model);
  }

  // Active models, plus the one already assigned as primary even when it is retired, so the form
  // never shows a model the task does not use
  protected primaryChoices(draft: Draft): Model[] {
    return this.models().filter((m) => m.status === 'active' || m.id === draft.primary);
  }

  // Active models that are neither the primary nor already in the list
  protected fallbackChoices(draft: Draft): Model[] {
    return this.models().filter(
      (m) => m.status === 'active' && m.id !== draft.primary && !draft.fallbacks.includes(m.id),
    );
  }

  protected usesRetired(draft: Draft): boolean {
    return this.models().some(
      (m) => m.status === 'retired' && [draft.primary, ...draft.fallbacks].includes(m.id),
    );
  }

  // The API refuses a task without a primary, or one that names a retired model
  protected canSave(draft: Draft): boolean {
    return draft.primary !== '' && !this.usesRetired(draft);
  }

  protected setPrimary(taskName: string, id: string): void {
    this.update(taskName, (d) => ({
      primary: id,
      fallbacks: d.fallbacks.filter((f) => f !== id),
    }));
  }

  protected addFallback(taskName: string, id: string): void {
    if (id === '') {
      return;
    }
    this.update(taskName, (d) =>
      d.fallbacks.includes(id) || d.primary === id || d.fallbacks.length >= MAX_FALLBACK_MODELS
        ? d
        : { ...d, fallbacks: [...d.fallbacks, id] },
    );
  }

  protected removeFallback(taskName: string, index: number): void {
    this.update(taskName, (d) => ({ ...d, fallbacks: d.fallbacks.filter((_, i) => i !== index) }));
  }

  protected move(taskName: string, index: number, by: -1 | 1): void {
    this.update(taskName, (d) => {
      const target = index + by;
      if (target < 0 || target >= d.fallbacks.length) {
        return d;
      }
      const fallbacks = [...d.fallbacks];
      [fallbacks[index], fallbacks[target]] = [fallbacks[target]!, fallbacks[index]!];
      return { ...d, fallbacks };
    });
  }

  private update(taskName: string, change: (draft: Draft) => Draft): void {
    this.drafts.update((all) => ({ ...all, [taskName]: change(this.draftOf(taskName)) }));
  }

  // `saved` names the task just saved: only its form is reset, so changes to the others are kept
  private async load(saved?: string): Promise<void> {
    try {
      const [tasks, models] = await Promise.all([this.api.tasks(), this.api.models()]);
      this.tasks.set(tasks);
      this.models.set(models);
      const stored = Object.fromEntries(
        tasks.map((t) => [
          t.taskName,
          { primary: t.modelConfigId ?? '', fallbacks: [...t.fallbackModelConfigIds] },
        ]),
      );
      this.drafts.update((drafts) =>
        saved === undefined ? stored : { ...stored, ...drafts, [saved]: stored[saved]! },
      );
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  protected async save(event: Event, taskName: string): Promise<void> {
    event.preventDefault();
    const draft = this.draftOf(taskName);
    if (!this.canSave(draft)) {
      return;
    }
    this.error.set(null);
    try {
      await this.api.setTask(taskName, {
        modelConfigId: draft.primary,
        fallbackModelConfigIds: draft.fallbacks,
      });
    } catch (error) {
      this.error.set(errorText(error));
      return;
    }
    await this.load(taskName);
  }
}
