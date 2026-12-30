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
import { emptyFact, headOf, KIND_NAMES, namesakes, ownName, placeLabels } from './new-fact';

// What "Add to this" offers in each container
const IN: Record<ContainerKind, FactKind[]> = {
  job: ['accomplishment', 'employment'],
  project: ['accomplishment', 'project'],
  school: ['education'],
};

type Place = Pick<CreateFactRequest, 'containerId' | 'newContainer'>;

// The fact with the name of its job, school or project filled in
function withName(payload: FactPayload, name: string | null): FactPayload {
  switch (payload.kind) {
    case 'employment':
      return { ...payload, employer: name };
    case 'education':
      return { ...payload, institution: name };
    case 'project':
      return { ...payload, name: name ?? '' };
    default:
      return payload;
  }
}

// a job's title and dates, and a project's name, dates and link, are one fact each
const isHead = (kind: FactKind) => kind === 'employment' || kind === 'project';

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
      <div class="fields">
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
            <p class="note wide">It is listed as a job of its own, under the employer’s name.</p>
          } @else if (
            d.kind === 'accomplishment' || d.kind === 'education' || d.kind === 'project'
          ) {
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
      </div>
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
    const headed = headOf(place, this.facts()) !== undefined;
    return IN[place.kind].filter((kind) => !headed || !isHead(kind));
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
    const chosen = this.containers().find(({ id }) => id === value);
    this.draft.update((draft) =>
      draft?.kind === 'education' || draft?.kind === 'project'
        ? withName(draft, chosen ? ownName(chosen, this.facts()) : null)
        : draft,
    );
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
    const place = this.place();
    const payload = emptyFact(kind);
    return place ? withName(payload, ownName(place, this.facts())) : payload;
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
      case 'education':
        if (chosen) {
          return this.into(chosen, payload);
        }
        return payload.institution === null
          ? 'Enter the name of the school under “School”, or choose a listed one.'
          : this.byName('school', payload.institution, payload);
      case 'project':
        if (chosen) {
          return this.into(chosen, payload);
        }
        return payload.name
          ? this.byName('project', payload.name, payload)
          : 'Enter the name of the project under “Project name”, or choose a listed one.';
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
    const name = this.newName().replace(/\s+/g, ' ').trim();
    return name === ''
      ? 'Enter a name for it, or choose a listed one.'
      : this.byName(where === 'new:job' ? 'job' : 'project', name, payload);
  }

  // The listed container that a typed name stands for, or a new one of that name
  private byName(kind: ContainerKind, name: string, payload: FactPayload): Place | string {
    const listed = namesakes(this.containers(), kind, name);
    // of several, only those that can take the fact are in question
    const open = listed.filter((container) => typeof this.into(container, payload) !== 'string');
    if (open.length > 1) {
      return `“${name}” is listed more than once. Choose one under “Listed under”.`;
    }
    const match = open[0] ?? listed[0];
    return match ? this.into(match, payload) : { containerId: null, newContainer: { kind, name } };
  }

  private into(container: ContainerResponse, payload: FactPayload): Place | string {
    if (isHead(payload.kind) && headOf(container, this.facts())) {
      const has = payload.kind === 'project' ? 'name, dates and link' : 'title and dates';
      return `“${container.name}” already has its ${has}. Edit them there.`;
    }
    return { containerId: container.id };
  }
}
