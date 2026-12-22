import { Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type {
  ContainerResponse,
  FactKind,
  FactPayload,
  GapAnswerRequest,
  GapQuestionResponse,
  RequirementKind,
} from '@resumetailor/shared';
import { FactEditor } from '../facts/fact-editor';
import { TOPICS } from '../facts/fact-text';
import { FactsApi } from '../facts/facts-api';
import { errorText } from '../shared/error-text';
import { ApplicationsApi } from './applications-api';

// What stands behind a fact that answered a question
export type AnsweringFact = 'waiting' | 'counted' | 'unused' | null;

// a job itself is never asked for as the answer
type AnswerKind = Exclude<FactKind, 'employment'>;

// The kind of fact that can show a permit, a degree or a certificate, as the API has it. Anything else
// may be shown by a skill or an achievement.
const SHOWN_BY: Partial<Record<RequirementKind, AnswerKind[]>> = {
  eligibility: ['eligibility'],
  degree: ['education'],
  certification: ['certification'],
};
const KIND_NAMES: Partial<Record<AnswerKind, string>> = {
  skill_claim: 'A skill',
  accomplishment: 'Something I achieved',
};

// An empty fact for the form
function starter(kind: AnswerKind): FactPayload {
  const schemaVersion = 1;
  switch (kind) {
    case 'eligibility':
      return { kind, schemaVersion, topic: 'work_authorization', statement: '' };
    case 'education':
      return {
        kind,
        schemaVersion,
        institution: null,
        credential: null,
        field: null,
        period: { start: null, end: null },
      };
    case 'certification':
      return { kind, schemaVersion, name: '', issuer: null, issued: null, expires: null };
    case 'accomplishment':
      return { kind, schemaVersion, text: '', skills: [], period: null, metrics: [] };
    case 'skill_claim':
      return { kind, schemaVersion, skill: '', detail: null };
  }
}

// the API keeps a name with each run of blanks as one space
const nameKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();

type Draft = { answer: 'met' | 'partial'; payload: FactPayload; containerId: string | null };

// One gap question and the answer to it. It keeps what was typed while the page around it loads again.
@Component({
  selector: 'app-gap-question',
  imports: [RouterLink, FactEditor],
  template: `
    @let q = question();
    @let id = 'question-' + q.id;
    <p class="question" [id]="id" tabindex="-1" #heading>{{ q.question }}</p>
    @if (q.answer && q.answer.answer !== 'not_met') {
      <p>You answered {{ q.answer.answer === 'met' ? 'yes' : 'partly' }}.</p>
      @if (fact() === 'waiting') {
        <p class="note">
          The fact waits for your approval. It counts after you approve it and calculate the score
          again. <a routerLink="/facts">Review it in your record</a>.
        </p>
      } @else if (fact() === 'counted') {
        <p class="note">The score counts your fact.</p>
      } @else if (fact() === 'unused') {
        <p class="note">Your fact is approved, but this score does not use it.</p>
      }
    } @else {
      @if (q.answer) {
        <p class="note">You answered no. If that is wrong, answer again with the fact.</p>
      }
      <div class="actions">
        @for (choice of choices; track choice.answer) {
          <button
            type="button"
            [attr.data-test]="choice.test"
            [attr.aria-describedby]="id"
            [attr.aria-expanded]="draft()?.answer === choice.answer"
            [disabled]="busy()"
            (click)="open(choice.answer, $event)"
          >
            {{ choice.label }}
          </button>
        }
        @if (!q.answer) {
          <button
            type="button"
            data-test="no"
            [attr.aria-describedby]="id"
            [disabled]="busy()"
            (click)="deny()"
          >
            No
          </button>
        }
      </div>
    }
    @if (draft(); as d) {
      <p>
        Your answer is {{ d.answer === 'met' ? 'yes' : 'partly' }}. Add the fact that shows it. It
        counts after you approve it and calculate the score again.
      </p>
      @if (kinds().length > 1) {
        <label>
          What shows it
          <select name="kind" (change)="setKind(kindBox.value)" #kindBox>
            @for (kind of kinds(); track kind) {
              <option [value]="kind" [selected]="kind === d.payload.kind">
                {{ kindNames[kind] }}
              </option>
            }
          </select>
        </label>
      }
      @if (d.payload.kind === 'eligibility') {
        <label>
          What it is about
          <select name="topic" (change)="setTopic(topicBox.value)" #topicBox>
            @for (topic of topics; track topic[0]) {
              <option [value]="topic[0]" [selected]="topic[0] === d.payload.topic">
                {{ topic[1] }}
              </option>
            }
          </select>
        </label>
      }
      @if (places().length > 0 || d.payload.kind === 'education') {
        <label>
          Listed in your record under
          <select name="container" (change)="setContainer(placeBox.value)" #placeBox>
            <option value="">
              {{
                d.payload.kind === 'education'
                  ? 'A new school, named under “School” below'
                  : 'None of these'
              }}
            </option>
            @for (place of places(); track place.id) {
              <option [value]="place.id" [selected]="place.id === d.containerId">
                {{ place.name }}
              </option>
            }
          </select>
        </label>
      }
      <app-fact-editor
        saveLabel="Save answer"
        discardLabel="Discard answer"
        [payload]="d.payload"
        [busy]="busy()"
        [error]="error()"
        (save)="save($event)"
        (cancelled)="discard()"
      />
    } @else if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
    }
    .question {
      font-weight: 600;
    }
    label,
    app-fact-editor {
      display: block;
      max-width: 42rem;
    }
  `,
})
export class GapQuestion {
  private readonly api = inject(ApplicationsApi);
  private readonly factsApi = inject(FactsApi);

  readonly question = input.required<GapQuestionResponse>();
  readonly requirement = input.required<RequirementKind>();
  readonly containers = input.required<ContainerResponse[]>();
  readonly fact = input<AnsweringFact>(null);
  // loads the application again; the buttons wait for it
  readonly reload = input.required<() => Promise<unknown>>();

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly choices = [
    { answer: 'met', test: 'yes', label: 'Yes' },
    { answer: 'partial', test: 'partly', label: 'Partly' },
  ] as const;
  protected readonly kindNames = KIND_NAMES;
  protected readonly topics = Object.entries(TOPICS);
  protected readonly draft = signal<Draft | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private opener: HTMLElement | null = null;
  private readonly added: ContainerResponse[] = [];

  protected readonly kinds = computed(
    (): AnswerKind[] => SHOWN_BY[this.requirement()] ?? ['skill_claim', 'accomplishment'],
  );
  // where a fact of this kind can belong: a degree to a school, a skill or an achievement to anything
  protected readonly places = computed(() => {
    const kind = this.draft()?.payload.kind;
    if (kind === 'education') {
      return this.containers().filter((container) => container.kind === 'school');
    }
    return kind === 'skill_claim' || kind === 'accomplishment' ? this.containers() : [];
  });

  protected open(answer: Draft['answer'], event: Event): void {
    this.opener = event.currentTarget as HTMLElement;
    this.error.set(null);
    this.draft.update((draft) =>
      draft
        ? { ...draft, answer }
        : { answer, payload: starter(this.kinds()[0]!), containerId: null },
    );
  }

  protected discard(): void {
    this.draft.set(null);
    this.error.set(null);
    // the buttons are gone when the question was answered in the meantime
    (this.opener?.isConnected ? this.opener : this.heading().nativeElement).focus();
  }

  protected setKind(value: string): void {
    const kind = this.kinds().find((option) => option === value);
    if (kind) {
      this.error.set(null);
      this.draft.update((draft) => draft && { ...draft, payload: starter(kind) });
    }
  }

  protected setTopic(value: string): void {
    this.draft.update((draft) =>
      draft?.payload.kind === 'eligibility'
        ? { ...draft, payload: { ...draft.payload, topic: value as keyof typeof TOPICS } }
        : draft,
    );
  }

  protected setContainer(value: string): void {
    this.error.set(null);
    this.draft.update((draft) => draft && { ...draft, containerId: value || null });
  }

  protected deny(): Promise<void> {
    return this.send(() => Promise.resolve({ answer: 'not_met' }));
  }

  protected save(payload: FactPayload): Promise<void> {
    const draft = this.draft();
    if (!draft) {
      return Promise.resolve();
    }
    const { answer, containerId } = draft;
    // the API takes a degree only in a school
    if (payload.kind !== 'education' || containerId !== null) {
      return this.send(() => Promise.resolve({ answer, containerId, payload }));
    }
    const school = payload.institution;
    if (school === null) {
      this.error.set('Enter the name of the school under “School”, or choose a listed one.');
      return Promise.resolve();
    }
    return this.send(async () => ({ answer, containerId: await this.schoolFor(school), payload }));
  }

  // the listed school of that name, or a new one. The answer keeps the name that was typed, so another
  // try after a correction looks again.
  private async schoolFor(name: string): Promise<string> {
    const listed = [...this.containers(), ...this.added].find(
      (c) => c.kind === 'school' && nameKey(c.name) === nameKey(name),
    );
    if (listed) {
      return listed.id;
    }
    const school = await this.factsApi.createContainer('school', name);
    // known here even when the list can't be loaded again
    this.added.push(school);
    return school.id;
  }

  private async send(request: () => Promise<GapAnswerRequest>): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.answer(this.question().id, await request());
      this.draft.set(null);
      await this.reload()();
      this.heading().nativeElement.focus();
    } catch (error) {
      // the form stays open with what was typed, beside what the server has now
      this.error.set(errorText(error));
      await this.reload()();
    }
    this.busy.set(false);
  }
}
