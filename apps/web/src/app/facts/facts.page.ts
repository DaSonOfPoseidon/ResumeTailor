import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  type ContainerResponse,
  type FactPayload,
  type FactResponse,
  type FactRevisionResponse,
  type FactsResponse,
  missingPartsText,
  uncoveredNumbers,
} from '@resumetailor/shared';
import { ConfirmButton } from '../shared/confirm-button';
import { errorText } from '../shared/error-text';
import { AddFact } from './add-fact';
import { FactChanges } from './fact-changes';
import { FactEditor } from './fact-editor';
import { factText, STATUS_TEXT, uncoveredNote } from './fact-text';
import { FactsApi, hasDoubles } from './facts-api';
import { isLive } from './new-fact';

// What stands in the margin beside a version of a fact
type Mark = 'in-use' | 'waiting' | 'rejected' | 'retired';
type Version = { mark: Mark; label: string; revision: FactRevisionResponse };
// what a waiting change is compared with, and what that is called
type Change = { before: FactPayload; label: string };
type Row = { fact: FactResponse; versions: Version[]; waiting: boolean; change: Change | null };
type Group = {
  id: string;
  name: string;
  // the job, project or school, where the group is one
  place: ContainerResponse | null;
  rows: Row[];
  waiting: string[];
};

// Facts that belong to no job, project or school
const LOOSE: { id: string; name: string; kinds: FactResponse['kind'][] }[] = [
  { id: 'skills', name: 'Skills', kinds: ['skill_claim'] },
  { id: 'certifications', name: 'Certifications', kinds: ['certification'] },
  { id: 'eligibility', name: 'Eligibility', kinds: ['eligibility'] },
  { id: 'other', name: 'Other', kinds: ['accomplishment', 'employment', 'education', 'project'] },
];

function rowOf(fact: FactResponse, refusedOver?: string): Row {
  const retired = fact.status === 'retired';
  const pending = fact.newest.status === 'pending';
  // shown as one table of what changes, in place of the version in use and the changed one
  const change =
    !retired && pending && fact.before !== null
      ? { before: fact.before, label: fact.current ? 'In use now' : 'Now, not in use yet' }
      : null;
  const versions: Version[] = [];
  if (fact.current && !change) {
    versions.push(
      retired
        ? { mark: 'retired', label: 'Retired', revision: fact.current }
        : { mark: 'in-use', label: 'In use', revision: fact.current },
    );
  }
  // a rejected change of a fact in use is only in its history, unless a save was refused over it
  const shown = pending || fact.newest.id === refusedOver;
  if (fact.current === null || (shown && fact.newest.id !== fact.current.id)) {
    versions.push(
      retired
        ? { mark: 'retired', label: 'Retired', revision: fact.newest }
        : pending
          ? { mark: 'waiting', label: 'Waiting', revision: fact.newest }
          : { mark: 'rejected', label: 'Rejected', revision: fact.newest },
    );
  }
  return { fact, versions, waiting: !retired && pending, change };
}

// A project's own fact heads its group, so it comes first; the rest keep their order
const headFirst = (rows: Row[]) =>
  [...rows].sort((a, b) => Number(b.fact.kind === 'project') - Number(a.fact.kind === 'project'));

// Neither in use nor waiting for a decision
const isSettledAway = (row: Row) => !isLive(row.fact);

// The master record: every fact with its state in the margin
@Component({
  selector: 'app-facts-page',
  imports: [RouterLink, ConfirmButton, FactEditor, AddFact, FactChanges],
  template: `
    <h1>Your record</h1>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @if (data(); as d) {
      @if (d.facts.length === 0) {
        <p>
          There is nothing here yet. Import a resume, and its content becomes facts to review, or
          add them one at a time.
        </p>
      } @else {
        <p role="status" data-test="summary" class="summary">{{ summary() }}</p>
        @if (hidden() > 0) {
          <label class="check">
            <input
              type="checkbox"
              name="all"
              [checked]="showAll()"
              (change)="showAll.set(all.checked)"
              #all
            />
            Show {{ hidden() }} rejected or retired
          </label>
        }
      }
      <div class="actions">
        <a routerLink="/import" class="button" [class.primary]="d.facts.length === 0"
          >Import a resume</a
        >
        @if (lacking() !== 0) {
          <a routerLink="/facts/gaps" class="button" data-test="gaps">
            {{ lacking() ? 'Fill the gaps (' + lacking() + ')' : 'Fill the gaps' }}
          </a>
        }
        @if (doubled(); as doubles) {
          <a routerLink="/facts/doubles" class="button" data-test="doubles">
            {{ doubles.count ? 'Doubles (' + doubles.count + ')' : 'Doubles' }}
          </a>
        }
        <button
          type="button"
          data-test="add-fact"
          [attr.aria-expanded]="addingAtTop()"
          [disabled]="adding() !== null"
          (click)="openAdd(null, $event)"
          #addButton
        >
          Add a fact
        </button>
      </div>
      @if (addingAtTop()) {
        <app-add-fact
          class="at-top"
          [containers]="d.containers"
          [facts]="d.facts"
          [reload]="reload"
          (added)="showAdded($event)"
          (cancelled)="closeAdd()"
        />
      }
      @for (group of groups(); track group.id) {
        <section class="group" [attr.aria-labelledby]="'group-' + group.id">
          <header>
            <h2 [id]="'group-' + group.id">{{ group.name }}</h2>
            <div class="actions">
              @if (group.waiting.length > 1) {
                <button
                  type="button"
                  data-test="approve-all"
                  [disabled]="busy()"
                  (click)="approveAll(group)"
                >
                  Approve all {{ group.waiting.length }}
                </button>
              }
              @if (group.place) {
                <button
                  type="button"
                  data-test="add-here"
                  [attr.aria-describedby]="'group-' + group.id"
                  [attr.aria-expanded]="adding()?.at === group.id"
                  [disabled]="adding() !== null"
                  (click)="openAdd(group.id, $event)"
                >
                  Add to this
                </button>
              }
            </div>
          </header>
          <ul>
            @for (row of group.rows; track row.fact.id) {
              <li data-test="fact" [id]="'fact-' + row.fact.id" tabindex="-1">
                @for (version of row.versions; track version.revision.id) {
                  <div class="version" [class]="version.mark" data-test="version">
                    <span class="mark">{{ version.label }}</span>
                    @if (row.change; as change) {
                      <div>
                        <div [id]="'text-' + version.revision.id">
                          <p class="main">{{ text(version.revision).main }}</p>
                        </div>
                        <app-fact-changes
                          [before]="change.before"
                          [after]="version.revision.payload"
                          [beforeLabel]="change.label"
                          afterLabel="After you approve"
                        />
                      </div>
                    } @else {
                      <div [id]="'text-' + version.revision.id">
                        <p class="main">{{ text(version.revision).main }}</p>
                        @for (detail of text(version.revision).details; track $index) {
                          <p class="detail">{{ detail }}</p>
                        }
                      </div>
                    }
                  </div>
                }
                @if (editing()?.factId === row.fact.id) {
                  <app-fact-editor
                    class="beside"
                    [payload]="editing()!.payload"
                    [busy]="busy()"
                    [error]="editError()"
                    (save)="revise($event)"
                    (cancelled)="editing.set(null)"
                  />
                } @else if (row.fact.status === 'active') {
                  @if (row.waiting) {
                    @if (missing(row.fact.newest); as lacking) {
                      <p class="note beside" data-test="missing">{{ lacking }}</p>
                    }
                    @for (number of uncovered(row.fact.newest); track number) {
                      <p class="note beside" data-test="uncovered">{{ uncoveredNote(number) }}</p>
                    }
                  }
                  @if (lacksEmployer(row)) {
                    <p class="note beside" data-test="no-employer">This job has no employer.</p>
                  }
                  @if (row.change && !row.fact.current) {
                    <p class="note beside" data-test="reject-drops">
                      Rejecting drops this fact, not only the change.
                    </p>
                  }
                  <div class="actions beside">
                    @if (row.waiting) {
                      <button
                        type="button"
                        class="primary"
                        data-test="approve"
                        [attr.aria-describedby]="'text-' + row.fact.newest.id"
                        [disabled]="busy()"
                        (click)="decide(row.fact, 'approved')"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        data-test="reject"
                        [attr.aria-describedby]="'text-' + row.fact.newest.id"
                        [disabled]="busy()"
                        (click)="decide(row.fact, 'rejected')"
                      >
                        Reject
                      </button>
                    }
                    <button
                      type="button"
                      data-test="edit"
                      [attr.aria-describedby]="'text-' + row.versions.at(-1)!.revision.id"
                      [disabled]="busy()"
                      (click)="edit(row)"
                    >
                      Edit
                    </button>
                    @if (row.fact.current) {
                      <app-confirm-button
                        label="Stop using"
                        question="Stop using this fact?"
                        [describedBy]="'text-' + row.versions[0]!.revision.id"
                        [disabled]="busy()"
                        (confirmed)="retire(row.fact)"
                      />
                    }
                    @if (row.fact.newest.number > 1) {
                      <button
                        type="button"
                        data-test="history"
                        [attr.aria-expanded]="history()?.factId === row.fact.id"
                        (click)="toggleHistory(row.fact.id)"
                      >
                        History
                      </button>
                    }
                  </div>
                }
                @if (history(); as h) {
                  @if (h.factId === row.fact.id) {
                    <ol class="history beside" data-test="history-list">
                      @for (revision of h.revisions; track revision.id) {
                        <li>
                          <span class="note"
                            >Version {{ revision.number }}, {{ statusText[revision.status] }}</span
                          >
                          {{ text(revision).main }}
                          @for (detail of text(revision).details; track $index) {
                            <span class="detail">{{ detail }}</span>
                          }
                        </li>
                      }
                    </ol>
                  }
                }
              </li>
            }
            @if (group.place && adding()?.at === group.id) {
              <li>
                <app-add-fact
                  class="beside"
                  [containers]="d.containers"
                  [facts]="d.facts"
                  [place]="group.place"
                  [reload]="reload"
                  (added)="showAdded($event)"
                  (cancelled)="closeAdd()"
                />
              </li>
            }
          </ul>
        </section>
      }
    }
  `,
  styleUrl: './facts.page.scss',
})
export class FactsPage {
  private readonly api = inject(FactsApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly addButton = viewChild<ElementRef<HTMLButtonElement>>('addButton');
  private opener: HTMLElement | null = null;
  // the form for a new fact: at the top of the page (null), or in a container
  protected readonly adding = signal<{ at: string | null } | null>(null);
  // not asked in the template, where `adding()?.at` is null also when no form is open
  protected readonly addingAtTop = computed(() => this.adding()?.at === null);

  protected readonly data = signal<FactsResponse | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly editError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly showAll = signal(false);
  // how many facts lack something, or null if that couldn't be counted
  protected readonly lacking = signal<number | null>(0);
  // the link to the doubles, or null without anything there; the count is how many to merge and to decide,
  // null if that couldn't be counted
  protected readonly doubled = signal<{ count: number | null } | null>(null);
  private counts = 0;
  // what the open form started from: a reload of the list doesn't change it
  protected readonly editing = signal<{
    factId: string;
    basedOn: string;
    payload: FactPayload;
    // the newer version a save was refused over, which is shown while the form is open
    refusedOver?: string;
  } | null>(null);
  protected readonly history = signal<{
    factId: string;
    revisions: FactRevisionResponse[];
  } | null>(null);
  protected readonly statusText = STATUS_TEXT;

  private readonly rows = computed(() => {
    const refusedOver = this.editing()?.refusedOver;
    return (this.data()?.facts ?? []).map((fact) => rowOf(fact, refusedOver));
  });
  protected readonly hidden = computed(() => this.rows().filter(isSettledAway).length);
  protected readonly summary = computed(() => {
    const inUse = this.rows().filter(
      ({ fact }) => fact.status === 'active' && fact.current !== null,
    ).length;
    const waiting = this.rows().filter((row) => row.waiting).length;
    return `${inUse} in use, ${waiting} waiting for you. Only what you approve is used in an application.`;
  });
  protected readonly groups = computed((): Group[] => {
    // an open form stays, so that why it was refused can be read
    const edited = this.editing()?.factId;
    const rows = this.rows().filter(
      (row) => this.showAll() || row.fact.id === edited || !isSettledAway(row),
    );
    const addingAt = this.adding()?.at;
    const group = (
      id: string,
      name: string,
      place: ContainerResponse | null,
      own: Row[],
    ): Group => ({
      id,
      name,
      place,
      rows: headFirst(own),
      // one that lacks parts would be refused, and would stop the others
      waiting: own
        .filter((row) => row.waiting && missingPartsText(row.fact.newest.payload) === null)
        .map((row) => row.fact.newest.id),
    });
    return [
      ...(this.data()?.containers ?? []).map((place) =>
        group(
          place.id,
          place.name,
          place,
          rows.filter(({ fact }) => fact.containerId === place.id),
        ),
      ),
      ...LOOSE.map(({ id, name, kinds }) =>
        group(
          id,
          name,
          null,
          rows.filter(({ fact }) => fact.containerId === null && kinds.includes(fact.kind)),
        ),
      ),
      // a container whose form is open stays, also with nothing else to show
    ].filter(({ rows: own, place }) => own.length > 0 || (place !== null && place.id === addingAt));
  });

  constructor() {
    void this.load();
  }

  protected text = (revision: FactRevisionResponse) => factText(revision.payload);
  protected missing = (revision: FactRevisionResponse) => missingPartsText(revision.payload);
  protected readonly uncoveredNote = uncoveredNote;
  // an import leaves it out where the resume names none, and doesn't guess it from the jobs around it
  protected lacksEmployer({ fact, waiting }: Row): boolean {
    const { payload } = waiting ? fact.newest : (fact.current ?? fact.newest);
    return payload.kind === 'employment' && payload.employer === null;
  }

  // only a free line is reworded, so only its numbers need a result
  protected uncovered({ payload }: FactRevisionResponse): string[] {
    return payload.kind === 'accomplishment' && payload.use === 'free'
      ? uncoveredNumbers(payload)
      : [];
  }

  protected openAdd(at: string | null, event: Event): void {
    this.opener = event.currentTarget as HTMLElement;
    this.adding.set({ at });
  }

  protected closeAdd(): void {
    this.adding.set(null);
    // the group, and its button with it, can be gone by now
    this.focusLater(() => (this.opener?.isConnected ? this.opener : null));
  }

  protected async showAdded(factId: string): Promise<void> {
    await this.load();
    this.adding.set(null);
    this.focusLater(() => this.host.nativeElement.querySelector<HTMLElement>(`#fact-${factId}`));
  }

  protected readonly reload = () => this.load();

  // once the page shows the change: what is focused may only then be there, or be enabled
  private focusLater(target: () => HTMLElement | null): void {
    afterNextRender(() => (target() ?? this.addButton()?.nativeElement)?.focus(), {
      injector: this.injector,
    });
  }

  protected edit({ fact, versions }: Row): void {
    this.editError.set(null);
    this.editing.set({
      factId: fact.id,
      basedOn: fact.newest.id,
      payload: versions.at(-1)!.revision.payload,
    });
  }

  protected decide(fact: FactResponse, decision: 'approved' | 'rejected'): Promise<void> {
    return this.change(() => this.api.decide(fact.newest.id, decision));
  }

  // Approves exactly the versions on the screen: one that was changed since is refused by the API
  protected approveAll(group: Group): Promise<void> {
    return this.change(async () => {
      for (const revisionId of group.waiting) {
        await this.api.decide(revisionId, 'approved');
      }
    });
  }

  protected retire(fact: FactResponse): Promise<void> {
    return this.change(() => this.api.retire(fact.id));
  }

  protected async revise(payload: FactPayload): Promise<void> {
    const edited = this.editing();
    if (this.busy() || edited === null) {
      return;
    }
    this.busy.set(true);
    this.editError.set(null);
    try {
      await this.api.revise(edited.factId, edited.basedOn, payload);
      this.editing.set(null);
      await this.load();
    } catch (error) {
      // the form stays open with what was typed
      this.editError.set(errorText(error));
      if (error instanceof HttpErrorResponse && error.status === 409) {
        // shows the newer version above the form, so saving again is the user's choice
        await this.load();
        const newest = this.data()?.facts.find(({ id }) => id === edited.factId)?.newest;
        const newer = newest !== undefined && newest.id !== edited.basedOn;
        this.editing.set({
          ...edited,
          basedOn: newest?.id ?? edited.basedOn,
          refusedOver: newer ? newest.id : edited.refusedOver,
        });
      }
    }
    this.busy.set(false);
  }

  protected async toggleHistory(factId: string): Promise<void> {
    if (this.history()?.factId === factId) {
      this.history.set(null);
      return;
    }
    try {
      this.history.set({ factId, revisions: await this.api.history(factId) });
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  // Makes a change and shows the result, also when only a part of it worked
  private async change(action: () => Promise<unknown>): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    let failure: string | null = null;
    try {
      await action();
    } catch (error) {
      failure = errorText(error);
    }
    await this.load();
    if (failure !== null) {
      this.error.set(failure);
    }
    this.busy.set(false);
  }

  private async load(): Promise<void> {
    try {
      this.data.set(await this.api.list());
      this.history.set(null);
      // beside the record: the page doesn't wait for them
      const turn = ++this.counts;
      void this.countGaps(turn);
      void this.countDoubles(turn);
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  private async countGaps(turn: number): Promise<void> {
    let lacking: number | null;
    try {
      lacking = (await this.api.gaps()).items.length;
    } catch {
      // the link stays, without a number
      lacking = null;
    }
    // an older answer can come after a newer one
    if (turn === this.counts) {
      this.lacking.set(lacking);
    }
  }

  private async countDoubles(turn: number): Promise<void> {
    let doubled: { count: number | null } | null;
    try {
      const doubles = await this.api.doubles();
      doubled = hasDoubles(doubles)
        ? { count: doubles.merges.length + doubles.lines.length }
        : null;
    } catch {
      doubled = { count: null };
    }
    if (turn === this.counts) {
      this.doubled.set(doubled);
    }
  }
}
