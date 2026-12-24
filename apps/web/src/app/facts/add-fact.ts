import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  type OnInit,
  output,
  signal,
} from '@angular/core';
import type {
  ContainerKind,
  ContainerResponse,
  CreateFactRequest,
  FactKind,
  FactPayload,
  FactResponse,
} from '@resumetailor/shared';
import { errorText } from '../shared/error-text';
import { FactEditor } from './fact-editor';
import { TOPICS } from './fact-text';
import { FactsApi } from './facts-api';
import { emptyFact, headOf, KIND_NAMES, namesakes, placeLabels } from './new-fact';

// What "Add to this" offers in each container. A job is never added to another: each gets its own.
const IN: Record<ContainerKind, FactKind[]> = {
  job: ['accomplishment'],
  project: ['accomplishment', 'project'],
  school: ['education'],
};

type Place = Pick<CreateFactRequest, 'containerId' | 'newContainer'>;

// A fact that the user writes: what it is, where it belongs and its content. It waits for approval like any
// other. Where a container is made for it, the API makes both or neither.
@Component({
  selector: 'app-add-fact',
  imports: [FactEditor],
  host: {
    role: 'group',
    '[attr.aria-label]': "place() ? 'Add to ' + place()!.name : 'Add a fact'",
  },
  template: `
    @if (draft(); as d) {
      @if (kinds().length > 1) {
        <label>
          What it is
          <select name="what" (change)="setKind(what.value)" #what>
            @for (kind of kinds(); track kind) {
              <option [value]="kind" [selected]="kind === d.kind">{{ kindNames[kind] }}</option>
            }
          </select>
        </label>
      }
      @if (d.kind === 'eligibility') {
        <label>
          What it is about
          <select name="topic" (change)="setTopic(topic.value)" #topic>
            @for (option of topics; track option[0]) {
              <option [value]="option[0]" [selected]="option[0] === d.topic">
                {{ option[1] }}
              </option>
            }
          </select>
        </label>
      }
      @if (!place()) {
        @if (d.kind === 'employment') {
          <p class="note">It is listed as a job of its own, under the employer’s name.</p>
        } @else if (d.kind === 'accomplishment' || d.kind === 'education' || d.kind === 'project') {
          <label>
            Listed under
            <select name="where" (change)="setWhere(whereBox.value)" #whereBox>
              @if (d.kind === 'accomplishment') {
                <option value="">Choose one</option>
                @for (group of groups(); track group.label) {
                  <optgroup [label]="group.label">
                    @for (option of group.places; track option.id) {
                      <option [value]="option.id" [selected]="option.id === where()">
                        {{ labels().get(option.id) }}
                      </option>
                    }
                  </optgroup>
                }
                <option value="new:job" [selected]="where() === 'new:job'">A new job</option>
                <option value="new:project" [selected]="where() === 'new:project'">
                  A new project
                </option>
              } @else {
                <option value="">
                  {{
                    d.kind === 'education'
                      ? 'A new school, named under “School” below'
                      : 'A new project, named under “Project name” below'
                  }}
                </option>
                @for (option of offered(); track option.id) {
                  <option [value]="option.id" [selected]="option.id === where()">
                    {{ labels().get(option.id) }}
                  </option>
                }
              }
            </select>
          </label>
          @if (where() === 'new:job' || where() === 'new:project') {
            <label>
              {{ where() === 'new:job' ? 'Name of the employer' : 'Name of the project' }}
              <input
                name="newName"
                [value]="newName()"
                (input)="newName.set(nameBox.value)"
                #nameBox
              />
            </label>
          }
        }
      }
      <!-- another kind gets a form of its own, so nothing of the last one stays in it -->
      @for (kind of [d.kind]; track kind) {
        <app-fact-editor
          saveLabel="Add fact"
          discardLabel="Cancel"
          [payload]="d"
          [busy]="busy()"
          [error]="error()"
          (save)="save($event)"
          (cancelled)="cancelled.emit()"
        />
      }
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: 42rem;
      overflow-wrap: anywhere;
    }
    app-fact-editor {
      display: block;
    }
  `,
})
export class AddFact implements OnInit {
  private readonly api = inject(FactsApi);

  readonly containers = input.required<ContainerResponse[]>();
  readonly facts = input.required<FactResponse[]>();
  // the container that the fact is added to, when the user didn't start at the top of the page
  readonly place = input<ContainerResponse | null>(null);
  // loads the record again
  readonly reload = input.required<() => Promise<unknown>>();
  // the id of the new fact
  readonly added = output<string>();
  readonly cancelled = output<void>();

  protected readonly kindNames = KIND_NAMES;
  protected readonly topics = Object.entries(TOPICS);
  protected readonly draft = signal<FactPayload | null>(null);
  protected readonly where = signal('');
  protected readonly newName = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly kinds = computed((): FactKind[] => {
    const place = this.place();
    if (place === null) {
      return Object.keys(KIND_NAMES) as FactKind[];
    }
    // a project has one fact with its name, dates and link
    return IN[place.kind].filter((kind) => kind !== 'project' || !headOf(place, this.facts()));
  });
  protected readonly labels = computed(() => placeLabels(this.containers(), this.facts()));
  // the jobs and the projects, for an achievement
  protected readonly groups = computed(() =>
    [
      { label: 'Jobs', places: this.containers().filter((c) => c.kind === 'job') },
      { label: 'Projects', places: this.containers().filter((c) => c.kind === 'project') },
    ].filter(({ places }) => places.length > 0),
  );
  // the schools for a degree, or the projects that still lack their name, dates and link
  protected readonly offered = computed(() => {
    const school = this.draft()?.kind === 'education';
    return this.containers().filter((container) =>
      school
        ? container.kind === 'school'
        : container.kind === 'project' && !headOf(container, this.facts()),
    );
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef);
    afterNextRender(() =>
      host.nativeElement.querySelector<HTMLElement>('select, textarea, input')?.focus(),
    );
  }

  ngOnInit(): void {
    this.draft.set(this.empty(this.kinds()[0]!));
  }

  protected setKind(value: string): void {
    const kind = this.kinds().find((option) => option === value);
    if (kind) {
      this.error.set(null);
      this.where.set('');
      this.draft.set(this.empty(kind));
    }
  }

  protected setTopic(value: string): void {
    this.draft.update((draft) =>
      draft?.kind === 'eligibility' ? { ...draft, topic: value as keyof typeof TOPICS } : draft,
    );
  }

  protected setWhere(value: string): void {
    this.error.set(null);
    this.where.set(value);
  }

  protected async save(payload: FactPayload): Promise<void> {
    if (this.busy()) {
      return;
    }
    const place = this.placeFor(payload);
    if (typeof place === 'string') {
      this.error.set(place);
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const { factId } = await this.api.create({ ...place, payload });
      // the page closes the form, so it stays busy
      this.added.emit(factId);
    } catch (error) {
      // the form stays open with what was typed. A save whose answer was lost shows up in the record.
      this.error.set(errorText(error));
      await this.reload()();
      this.busy.set(false);
    }
  }

  private empty(kind: FactKind): FactPayload {
    const name = this.place()?.name;
    const payload = emptyFact(kind);
    if (name !== undefined && payload.kind === 'project') {
      return { ...payload, name };
    }
    if (name !== undefined && payload.kind === 'education') {
      return { ...payload, institution: name };
    }
    return payload;
  }

  // Where the fact goes, or what the user still has to say about that
  private placeFor(payload: FactPayload): Place | string {
    const place = this.place();
    if (place !== null) {
      return this.into(place, payload);
    }
    const chosen = this.containers().find(({ id }) => id === this.where());
    switch (payload.kind) {
      case 'employment': {
        // two jobs at one employer are two containers, so a listed one is never taken
        const name = payload.employer ?? payload.title;
        return name === null
          ? 'Enter the employer or the title.'
          : { containerId: null, newContainer: { kind: 'job', name } };
      }
      case 'education': {
        if (chosen) {
          return this.into(chosen, payload);
        }
        const name = payload.institution;
        if (name === null) {
          return 'Enter the name of the school under “School”, or choose a listed one.';
        }
        const [listed] = namesakes(this.containers(), 'school', name);
        return listed
          ? this.into(listed, payload)
          : { containerId: null, newContainer: { kind: 'school', name } };
      }
      case 'project': {
        if (chosen) {
          return this.into(chosen, payload);
        }
        const name = payload.name;
        if (!name) {
          return 'Enter the name of the project under “Project name”, or choose a listed one.';
        }
        const listed = namesakes(this.containers(), 'project', name);
        const free = listed.find((container) => !headOf(container, this.facts())) ?? listed[0];
        return free
          ? this.into(free, payload)
          : { containerId: null, newContainer: { kind: 'project', name } };
      }
      case 'accomplishment':
        return chosen ? this.into(chosen, payload) : this.named(payload);
      default:
        return { containerId: null };
    }
  }

  // The job or project that an achievement's new name stands for
  private named(payload: FactPayload): Place | string {
    const where = this.where();
    if (where !== 'new:job' && where !== 'new:project') {
      return 'Choose where this belongs under “Listed under”.';
    }
    const kind = where === 'new:job' ? 'job' : 'project';
    const name = this.newName().replace(/\s+/g, ' ').trim();
    if (name === '') {
      return 'Enter a name for it, or choose a listed one.';
    }
    const listed = namesakes(this.containers(), kind, name);
    if (listed.length > 1) {
      return `“${name}” is listed more than once. Choose one under “Listed under”.`;
    }
    return listed[0]
      ? this.into(listed[0], payload)
      : { containerId: null, newContainer: { kind, name } };
  }

  private into(container: ContainerResponse, payload: FactPayload): Place | string {
    return payload.kind === 'project' && headOf(container, this.facts())
      ? `“${container.name}” already has its name, dates and link. Edit them there.`
      : { containerId: container.id };
  }
}
