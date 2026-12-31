import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SettingsApi, type Model, type Provider, type TaskModel } from '../settings/settings-api';
import { errorText } from '../shared/error-text';

export type ModelTask =
  | 'posting_analysis'
  | 'requirement_sorting'
  | 'fit_assessment'
  | 'tailor_entry'
  | 'truth_check'
  | 'find_details'
  | 'find_doubles';
// the API runs these on a model on your network only, fallbacks included
const LOCAL_ONLY: readonly ModelTask[] = ['find_details', 'find_doubles'];

const WORDS: Record<ModelTask, { sent: string; local: string; unset: string }> = {
  posting_analysis: {
    sent: 'To read the posting, its text is sent to',
    local:
      'A model on your network reads the posting. It goes to an outside model only if you approve that.',
    unset: 'No model is set to read the posting.',
  },
  requirement_sorting: {
    sent: 'To sort the requirements, their words are sent to',
    local:
      'A model on your network sorts the requirements. Their words go to an outside model only if you approve that.',
    unset: 'No model is set to sort the requirements.',
  },
  fit_assessment: {
    sent: "To compare, the posting's requirements and your approved facts are sent to",
    local:
      'A model on your network compares your approved facts with the requirements. They go to an outside model only if you approve that.',
    unset: 'No model is set to compare your facts.',
  },
  tailor_entry: {
    sent: "To write the resume, the posting's requirements and your approved facts are sent to",
    local:
      'A model on your network writes the resume from your approved facts. They go to an outside model only if you approve that.',
    unset: 'No model is set to write the resume.',
  },
  truth_check: {
    sent: 'To check each line of the resume, the line and the facts it cites are sent to',
    local:
      'A model on your network checks each line against its facts. They go to an outside model only if you approve that.',
    unset: 'No model is set to check the lines.',
  },
  find_details: {
    // never said: it is refused instead of sent
    sent: '',
    local: 'A model on your network reads your lines. They go to no outside model.',
    unset: 'Reading your lines needs a model on your network, with no outside fallback.',
  },
  find_doubles: {
    // never said: it is refused instead of sent
    sent: '',
    local: 'A model on your network compares your lines. They go to no outside model.',
    unset: 'Comparing your lines needs a model on your network, with no outside fallback.',
  },
};

type Settings = { tasks: TaskModel[]; models: Model[]; providers: Provider[] };

// What one task sends outside the network, or null without a model that can do it. A model on the network
// that comes first never moves to an outside one by itself (the API asks first).
function sentence(name: ModelTask, { tasks, models, providers }: Settings): string | null {
  const task = tasks.find(({ taskName }) => taskName === name);
  const active = (id: string) => models.find((m) => m.id === id && m.status === 'active');
  const primary = task?.modelConfigId ? active(task.modelConfigId) : undefined;
  if (!task || !primary) {
    return null;
  }
  const external = (model: Model) =>
    providers.find(({ id }) => id === model.providerId)?.locality !== 'local';
  const chain = [primary, ...task.fallbackModelConfigIds.flatMap((id) => active(id) ?? [])];
  if (LOCAL_ONLY.includes(name)) {
    return chain.some(external) ? null : WORDS[name].local;
  }
  if (!external(primary)) {
    return WORDS[name].local;
  }
  const names = chain.filter(external).map((model) => `${model.label} (${model.providerName})`);
  return `${WORDS[name].sent} ${names.join(', or if that does not work ')}, outside your network.`;
}

// Says which models get what, before the button that sends it. `ready` stays false until it has.
@Component({
  selector: 'app-model-note',
  imports: [RouterLink],
  template: `
    @if (error()) {
      <p role="alert" class="error">The names of the models could not be loaded. {{ error() }}</p>
      <button type="button" (click)="load()">Try again</button>
    }
    @for (line of lines(); track line.task) {
      <p class="note">
        @if (line.text) {
          {{ line.text }}
        } @else {
          {{ line.unset }} <a routerLink="/settings/tasks">Choose one in the task settings</a>.
        }
      </p>
    }
  `,
  styles: `
    :host {
      display: block;
      margin-bottom: var(--space-3);
    }
  `,
})
export class ModelNote {
  private readonly api = inject(SettingsApi);

  readonly tasks = input.required<readonly ModelTask[]>();

  private readonly settings = signal<Settings | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly lines = computed(() => {
    const settings = this.settings();
    return settings
      ? this.tasks().map((task) => ({
          task,
          text: sentence(task, settings),
          unset: WORDS[task].unset,
        }))
      : [];
  });
  readonly ready = computed(
    () => this.settings() !== null && this.lines().every(({ text }) => text !== null),
  );

  // whether the note says where the data of one task goes
  says(task: ModelTask): boolean {
    return this.lines().some((line) => line.task === task && line.text !== null);
  }

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      const [tasks, models, providers] = await Promise.all([
        this.api.tasks(),
        this.api.models(),
        this.api.providers(),
      ]);
      this.settings.set({ tasks, models, providers });
    } catch (error) {
      this.error.set(errorText(error));
    }
  }
}
