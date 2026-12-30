import {
  Component,
  computed,
  effect,
  inject,
  input,
  OnInit,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, type CanDeactivateFn, RouterLink } from '@angular/router';
import type { FactResponse, ResumeEntry, ResumeSection, UnitKind } from '@resumetailor/shared';
import { map } from 'rxjs';
import { ModelNote } from '../applications/model-note';
import { dateText, factText, periodText } from '../facts/fact-text';
import { ConfirmButton } from '../shared/confirm-button';
import { RowMenu } from '../shared/row-menu';
import { RunStatus } from '../shared/run-status';
import { VersionsList } from '../versions/versions-list';
import { CHANGED, DraftStore, entriesOf, unitsOf } from './draft-store';
import { DraftsApi } from './drafts-api';
import { Finalize } from './finalize';
import { Preview } from './preview';
import { TailorStart } from './tailor-start';
import { UnitCard } from './unit-card';

// the sections whose entries can be left out: those that a job, a project or a school heads
const HEADED = ['Work experience', 'Projects', 'Education'];

type Unused = { revisionId: string; kind: UnitKind; text: string };

// as the pages write it: an entry with one date shows it alone, not that the other one is missing
function headingPeriod(period: ResumeEntry['dates']): string {
  const [one, other] = new Set([period?.start, period?.end].filter((date) => !!date));
  return one && !other ? dateText(one) : periodText(period);
}

// The draft of one application: its lines on the left, its pages on the right
@Component({
  selector: 'app-editor-view',
  imports: [
    RouterLink,
    RunStatus,
    ModelNote,
    ConfirmButton,
    RowMenu,
    Preview,
    TailorStart,
    UnitCard,
    Finalize,
    VersionsList,
  ],
  providers: [DraftStore],
  template: `
    <a class="back" [routerLink]="['/applications', applicationId()]">Back to the application</a>
    <div class="top">
      <div class="title">
        <h1>Your resume</h1>
        @if (store.draft()) {
          <div class="count">
            <p class="progress" role="status" data-test="progress">
              {{ approved() }} of {{ store.units().length }} lines approved.
            </p>
            @if (store.openLines(); as open) {
              <p class="note" data-test="open-lines">
                {{ open === 1 ? '1 line is' : open + ' lines are' }} left to approve before you can
                finalize.
              </p>
            }
          </div>
        }
      </div>
      @if (store.draft(); as draft) {
        <!-- while the pages are large, the lines that these act on are not on the screen -->
        <app-finalize [hidden]="large()" (tried)="tries.set(tries() + 1)">
          <fieldset class="pages">
            <legend>Fit on</legend>
            @for (pages of [1, 2]; track pages) {
              <label>
                <input
                  #radio
                  type="radio"
                  name="pages"
                  [value]="pages"
                  [checked]="draft.document.pageTarget === pages"
                  [disabled]="locked()"
                  (change)="setTarget(radio)"
                />
                {{ pages === 1 ? '1 page' : '2 pages' }}
              </label>
            }
          </fieldset>
          @if (store.unchecked() && !store.checking()) {
            <button
              type="button"
              data-test="check"
              [disabled]="locked() || !models.says('truth_check')"
              (click)="store.check()"
            >
              Check the lines
            </button>
          }
          <button
            type="button"
            data-test="approve-all"
            [class.primary]="approvable()"
            [disabled]="locked()"
            (click)="approveAll()"
          >
            Approve all without problems
          </button>
          <app-row-menu label="More actions for your resume">
            <span data-test="tailor-again">
              <app-confirm-button
                label="Tailor again"
                question="Write the resume again? Lines that you wrote or changed stay, and new text is offered beside them."
                [disabled]="locked() || !models.ready()"
                (confirmed)="store.tailorAgain()"
              />
            </span>
          </app-row-menu>
        </app-finalize>
        <div class="notes" [hidden]="large()">
          <app-model-note #models [tasks]="['tailor_entry', 'truth_check']" />
          @if (sameModel()) {
            <p class="note" data-test="same-model">
              The model that wrote these lines also checked them, so it may pass its own mistakes.
              <a routerLink="/settings/tasks">Choose another model for the check</a>.
            </p>
          }
        </div>
      }
    </div>
    @if (store.loadError()) {
      <p role="alert" class="error">{{ store.loadError() }}</p>
      <button type="button" (click)="store.load()">Load again</button>
    }
    <div class="said">
      <p role="status" data-test="notice" tabindex="-1" id="notice">{{ store.notice() }}</p>
      @if (store.error()) {
        <p role="alert" class="error" data-test="action-error">{{ store.error() }}</p>
      }
    </div>
    @if (tailorShown(); as run) {
      <app-run-status [runId]="run" (ended)="store.ended('tailor', $event)" />
      @if (store.writing()) {
        <p class="note">The lines can be edited again once the resume is written.</p>
      }
    }
    <!-- after a load that failed, there may be a resume that the page has not read -->
    @if (
      store.loaded() &&
      !store.loadError() &&
      !store.draft() &&
      !store.writing() &&
      store.tailorRun()?.status !== 'succeeded'
    ) {
      <app-tailor-start [applicationId]="applicationId()" (started)="store.tailorStarted($event)" />
    }
    @if (store.draft(); as draft) {
      <div class="columns" [class.large]="preview.large()">
        <div [hidden]="preview.large()">
          @if (verifyShown(); as run) {
            <app-run-status [runId]="run" (ended)="store.ended('verify', $event)" />
            @if (store.verifyRun()?.status === 'failed') {
              <p data-test="check-failed">
                <a routerLink="/settings/tasks">Open the task settings</a>
              </p>
            }
          }
          @if (headings().length > 0) {
            <div class="headings" data-test="headings">
              <h2>Headings changed</h2>
              @for (item of headings(); track item.id) {
                <div class="heading" data-test="heading">
                  <p>{{ item.name }}: {{ item.messages }}</p>
                  @if (!item.held) {
                    <p class="note">
                      Its fact is no longer in your record, so this heading can’t be written again.
                      Leave it out below, or <a routerLink="/facts">check your record</a>.
                    </p>
                  }
                </div>
              }
              @if (rewritable()) {
                <button
                  type="button"
                  data-test="refresh-headings"
                  [disabled]="locked()"
                  (click)="refreshHeadings()"
                >
                  Write the headings again
                </button>
              }
            </div>
          }
          @for (gone of orphans(); track gone.id) {
            <div role="alert" class="error">
              <p>A line that you were editing was removed. You had typed: {{ gone.text }}</p>
              <button type="button" (click)="store.drop(gone.id)">Discard this text</button>
            </div>
          }

          @for (section of sections(); track section.id) {
            <section data-test="section" [attr.aria-labelledby]="'section-' + section.id">
              <header>
                <h2 [id]="'section-' + section.id" tabindex="-1">{{ section.heading }}</h2>
                <app-row-menu #menu [label]="'More actions for ' + section.heading">
                  <button
                    type="button"
                    data-test="section-up"
                    data-stay
                    [attr.aria-describedby]="'section-' + section.id"
                    [disabled]="locked() || $first"
                    (click)="moveSection(section, -1, menu)"
                  >
                    Move up
                  </button>
                  <button
                    type="button"
                    data-test="section-down"
                    data-stay
                    [attr.aria-describedby]="'section-' + section.id"
                    [disabled]="locked() || $last"
                    (click)="moveSection(section, 1, menu)"
                  >
                    Move down
                  </button>
                </app-row-menu>
              </header>
              @for (entry of section.entries; track entry.id) {
                <div class="entry" data-test="entry" [id]="'entry-' + entry.id" tabindex="-1">
                  @if (entry.title || entry.org || headed(section)) {
                    <div class="entry-head">
                      <div>
                        @if (entry.title || entry.org) {
                          <h3>{{ name(entry) }}</h3>
                          <p class="note">{{ period(entry.dates) }}</p>
                        }
                      </div>
                      @if (headed(section)) {
                        <app-row-menu [label]="'More actions for ' + (name(entry) || 'this entry')">
                          <span data-test="leave-out">
                            @if (entry.units.length > 0) {
                              <app-confirm-button
                                label="Leave out"
                                question="Leave this out and delete its lines?"
                                [disabled]="locked()"
                                (confirmed)="leaveOut(entry)"
                              />
                            } @else {
                              <button type="button" [disabled]="locked()" (click)="leaveOut(entry)">
                                Leave out
                              </button>
                            }
                          </span>
                        </app-row-menu>
                      }
                    </div>
                  }
                  @if (section.heading === 'Skills') {
                    <ul class="skills" data-test="skills">
                      @for (unit of entry.units; track unit.id) {
                        <li>
                          <app-unit-card [unit]="unit" [entry]="entry" [position]="$index" />
                        </li>
                      }
                    </ul>
                  } @else {
                    @for (unit of entry.units; track unit.id) {
                      <app-unit-card [unit]="unit" [entry]="entry" [position]="$index" />
                    }
                  }
                  <details class="add">
                    <summary>Add a line</summary>
                    @for (fact of unused().get(entry.id) ?? []; track fact.revisionId) {
                      <div class="unused" data-test="unused">
                        <p>{{ fact.text }}</p>
                        <button
                          type="button"
                          data-test="add-line"
                          [disabled]="locked()"
                          (click)="add(entry, fact)"
                        >
                          Add this line
                        </button>
                      </div>
                    } @empty {
                      <p class="note">
                        No approved fact is left to add here.
                        <a routerLink="/facts">Open your record</a>
                      </p>
                    }
                  </details>
                </div>
              }
            </section>
          }
          @if (leftOut().length > 0) {
            <section class="left-out" data-test="left-out" aria-labelledby="left-out">
              <h2 id="left-out">Left out</h2>
              @for (item of leftOut(); track item.id) {
                <div class="unused">
                  <p>{{ item.name }}</p>
                  @if (item.held) {
                    <button
                      type="button"
                      data-test="take-back"
                      [disabled]="locked()"
                      (click)="takeBack(item.id)"
                    >
                      Take back
                    </button>
                  } @else {
                    <p class="note">Its fact is no longer in your record.</p>
                  }
                </div>
              }
            </section>
          }
        </div>
        <app-preview
          #preview
          [draftId]="draft.id"
          [revision]="draft.revision"
          [target]="draft.document.pageTarget"
          [lines]="lines()"
          (goto)="store.focus('unit-' + $event)"
        />
      </div>
      <app-versions-list
        [applicationId]="applicationId()"
        [revision]="draft.revision"
        [made]="tries()"
      />
    }
  `,
  styleUrl: './editor.page.scss',
  host: { '(window:beforeunload)': 'unload($event)', '(mousedown)': 'keepTyping($event)' },
})
export class EditorView implements OnInit {
  protected readonly store = inject(DraftStore);
  private readonly api = inject(DraftsApi);

  readonly applicationId = input.required<string>();

  private readonly note = viewChild(ModelNote);
  private readonly pages = viewChild(Preview);
  // whether the pages stand in place of the lines
  protected readonly large = computed(() => this.pages()?.large() ?? false);
  // of finalizing, after each of which the list of the versions is read again
  protected readonly tries = signal(0);

  constructor() {
    effect(() => {
      const named = this.note()?.says('truth_check') ?? false;
      untracked(() => this.store.allowChecks(named));
    });
  }

  protected readonly period = headingPeriod;
  protected readonly locked = computed(() => this.store.writing());
  // a run is followed while it is open, and after it failed
  protected readonly tailorShown = computed(() =>
    this.store.writing() || this.store.tailorRun()?.status === 'failed'
      ? this.store.tailorRun()!.id
      : null,
  );
  protected readonly verifyShown = computed(() =>
    this.store.checking() || this.store.verifyRun()?.status === 'failed'
      ? this.store.verifyRun()!.id
      : null,
  );
  protected readonly approved = computed(() => this.store.units().length - this.store.openLines());
  // whether approving all of them would approve any, which makes it the next step
  protected readonly approvable = computed(() =>
    this.store.units().some(({ id }) => {
      const truth = this.store.draft()!.truth[id];
      return truth && !truth.approvedAt && truth.problems.length === 0;
    }),
  );
  protected readonly sameModel = computed(() =>
    Object.values(this.store.draft()?.truth ?? {}).some((truth) => truth.sameModelAsWriter),
  );
  // the facts that can head an entry, which has the id of its fact
  private readonly held = computed(
    () => new Set([...this.store.inUse().values()].map(({ id }) => id)),
  );
  // the entries whose heading is not that of the record
  protected readonly headings = computed(() => {
    const draft = this.store.draft();
    return (draft ? entriesOf(draft.document) : []).flatMap((entry) => {
      const checks = draft!.headingChecks[entry.id];
      return checks
        ? [
            {
              id: entry.id,
              name: this.name(entry) || 'An entry',
              messages: [...new Set(checks.map(({ message }) => message))].join(' '),
              held: this.held().has(entry.id),
            },
          ]
        : [];
    });
  });
  // writing the headings again changes none whose fact is gone
  protected readonly rewritable = computed(() => this.headings().some(({ held }) => held));
  // a section without entries has nothing to show or to order
  protected readonly sections = computed(
    () => this.store.draft()?.document.sections.filter(({ entries }) => entries.length > 0) ?? [],
  );
  protected readonly lines = computed(
    () => new Map(this.store.units().map(({ id, text }) => [id, text])),
  );
  protected readonly orphans = computed(() =>
    [...this.store.typed()]
      .filter(([id]) => !this.lines().has(id))
      .map(([id, { text }]) => ({ id, text })),
  );
  // for each entry, the approved facts that no line says yet
  protected readonly unused = computed(() => {
    const cited = new Set(this.store.units().flatMap((unit) => unit.supportingFactRevisionIds));
    const said = new Set(this.store.units().map(({ text }) => text));
    const facts = [...this.store.inUse().values()];
    return new Map(
      this.sections().flatMap((section) =>
        section.entries.map((entry): [string, Unused[]] => [
          entry.id,
          facts
            .flatMap((fact) => this.lineOf(fact, section, entry))
            .filter(({ revisionId, text }) => !cited.has(revisionId) && !said.has(text)),
        ]),
      ),
    );
  });
  protected readonly leftOut = computed(() => {
    const facts = this.store.facts()?.facts ?? [];
    return (this.store.draft()?.document.removedEntries ?? []).map((id) => {
      const fact = facts.find((one) => one.id === id);
      return {
        id,
        name: fact ? factText((fact.current ?? fact.newest).payload).main : 'An entry',
        held: this.held().has(id),
      };
    });
  });

  ngOnInit(): void {
    this.store.applicationId = this.applicationId();
    void this.store.load();
  }

  // the lines that a fact can add to an entry, as the fact has them
  private lineOf(fact: FactResponse, section: ResumeSection, entry: ResumeEntry): Unused[] {
    const { id, payload } = fact.current!;
    if (payload.kind === 'skill_claim' && section.heading === 'Skills') {
      return [{ revisionId: id, kind: 'skill_item', text: payload.skill }];
    }
    return payload.kind === 'accomplishment' &&
      entry.containerId !== null &&
      fact.containerId === entry.containerId
      ? [{ revisionId: id, kind: 'bullet', text: payload.text }]
      : [];
  }

  protected name = ({ title, org }: ResumeEntry) => [title, org].filter(Boolean).join(', ');
  protected headed = ({ heading }: ResumeSection) => HEADED.includes(heading);

  // Leaving a field saves it, and the answer can move a button away before the click on it ends. So a press
  // leaves the field focused, and what the button does saves the text first.
  protected keepTyping(event: Event): void {
    const pressed = (event.target as Element).closest('button, summary');
    if (pressed && document.activeElement instanceof HTMLTextAreaElement) {
      event.preventDefault();
    }
  }

  unload(event: Event): void {
    if (this.store.typed().size > 0) {
      event.preventDefault();
    }
  }

  async canLeave(): Promise<boolean> {
    if (await this.store.flush()) {
      return true;
    }
    const lose = window.confirm('Some text is not saved. Leave and lose it?');
    // or the view would send it once more as it goes
    if (lose) {
      this.store.discard();
    }
    return lose;
  }

  protected approveAll(): void {
    const saw = this.store.seen(this.store.units());
    void this.store.act(
      'approve-all',
      'Approved every line without problems.',
      async (draft) => {
        if (this.store.typed().size > 0) {
          return 'Save or discard your unsaved text first.';
        }
        return saw(unitsOf(draft)) ? this.api.approveAll(draft.id, draft.revision) : CHANGED;
      },
      'notice',
    );
  }

  protected async setTarget(radio: HTMLInputElement): Promise<void> {
    const pages = radio.value === '2' ? 2 : 1;
    await this.store.act(`pages:${pages}`, 'The page target is set.', (draft) =>
      this.api.setPageTarget(draft.id, draft.revision, pages),
    );
    // a refused change leaves the choice as it was
    radio.checked = this.store.draft()!.document.pageTarget === pages;
  }

  protected refreshHeadings(): void {
    void this.store.edit(
      'headings',
      'The headings are written again.',
      (draft) => this.api.refreshHeadings(draft.id, draft.revision),
      'notice',
    );
  }

  // Past the sections that aren't shown, which keep their places. The menu keeps the focus, so that the
  // section can be moved on.
  protected async moveSection(section: ResumeSection, by: -1 | 1, menu: RowMenu): Promise<void> {
    const shown = this.sections();
    const other = shown[shown.findIndex(({ id }) => id === section.id) + by]!;
    await this.store.act(`section:${section.id}`, 'Section moved.', (draft) => {
      const ids = draft.document.sections.map(({ id }) => id);
      const order = ids.map((id) =>
        id === section.id ? other.id : id === other.id ? section.id : id,
      );
      return this.api.setSectionOrder(draft.id, draft.revision, order);
    });
    menu.keep();
  }

  protected add(entry: ResumeEntry, { revisionId, kind, text }: Unused): void {
    void this.store.edit(
      `add:${entry.id}:${revisionId}`,
      'Line added.',
      (draft) =>
        this.api.addUnit(draft.id, entry.id, {
          expectedRevision: draft.revision,
          kind,
          text,
          supportingFactRevisionIds: [revisionId],
        }),
      // the new line, or its entry
      ({ document }) => {
        const added = entriesOf(document)
          .find(({ id }) => id === entry.id)
          ?.units.at(-1);
        return added ? `unit-${added.id}` : `entry-${entry.id}`;
      },
    );
  }

  protected leaveOut({ id, units }: ResumeEntry): void {
    const saw = this.store.seen(units);
    void this.store.act(
      `entry:${id}`,
      'Left out. You can take it back at the end of the list.',
      async (draft) =>
        saw(entriesOf(draft.document).find((one) => one.id === id)?.units ?? [])
          ? this.api.removeEntry(draft.id, id, draft.revision)
          : CHANGED,
      'notice',
    );
  }

  protected takeBack(entryId: string): void {
    void this.store.act(
      `entry:${entryId}`,
      'Taken back, without lines.',
      (draft) => this.api.restoreEntry(draft.id, entryId, draft.revision),
      `entry-${entryId}`,
    );
  }
}

// Another id in the address makes another view, so nothing of the last one stays or arrives late
@Component({
  selector: 'app-editor-page',
  imports: [EditorView],
  template: `
    @for (id of ids(); track id) {
      <app-editor-view [applicationId]="id" />
    }
  `,
})
export class EditorPage {
  private readonly view = viewChild(EditorView);
  protected readonly ids = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((params) => [params.get('id') ?? ''])),
    { initialValue: [] },
  );

  canLeave(): Promise<boolean> | boolean {
    return this.view()?.canLeave() ?? true;
  }
}

// a text that waits is saved before the page is left
export const leaveGuard: CanDeactivateFn<EditorPage> = (page) => page.canLeave();
