import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import type {
  DecideLinesRequest,
  DoubleFact,
  DoublesResponse,
  FactKind,
  FactsResponse,
  RunResponse,
} from '@resumetailor/shared';
import { ModelNote } from '../applications/model-note';
import { ConfirmButton } from '../shared/confirm-button';
import { errorText } from '../shared/error-text';
import { RunStatus } from '../shared/run-status';
import { FactChanges, notCarried } from './fact-changes';
import { factText } from './fact-text';
import { FactsApi } from './facts-api';
import { isHead, isLive, placeName } from './new-fact';

type Group = DoublesResponse['merges'][number];
type Pair = DoublesResponse['lines'][number];
type Keep = DecideLinesRequest['keep'];

// the comparison that goes on: the page follows it
const OPEN: readonly RunResponse['status'][] = ['queued', 'running', 'awaiting_user'];

// what goes before a name that doesn't say what it is of
const PREFIXES: Partial<Record<FactKind, string>> = {
  skill_claim: 'Skill',
  certification: 'Certification',
  project: 'Project',
  eligibility: 'Eligibility',
};

const groupKey = ({ keep }: Group) => keep.factId;
const pairKey = ({ first, second }: Pair) => `${first.factId} ${second.factId}`;
// another for a changed line, so that the question under a pair is about the lines that it shows
const versionOf = ({ first, second }: Pair) =>
  [first, second]
    .map(({ basedOnRevisionId, shownRevisionId }) => `${basedOnRevisionId} ${shownRevisionId}`)
    .join(' ');
const requestOf = ({ keep, others }: Group) => ({
  keepFactId: keep.factId,
  otherFactIds: others.map(({ factId }) => factId),
  basedOnRevisionIds: [keep, ...others].map(({ basedOnRevisionId }) => basedOnRevisionId),
  shownRevisionIds: [keep, ...others].map(({ shownRevisionId }) => shownRevisionId),
});

// whether two payloads state the same, in whatever order their keys stand
function samePayload(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return a === b;
  }
  const entries = Object.entries(a);
  return (
    entries.length === Object.keys(b).length &&
    entries.every(([key, value]) => samePayload(value, (b as Record<string, unknown>)[key]))
  );
}

// What is in the record twice, merged with a click, and then the lines that may say the same
@Component({
  selector: 'app-doubles-page',
  imports: [RouterLink, ModelNote, RunStatus, ConfirmButton, FactChanges],
  template: `
    <h1>Doubles</h1>
    <p><a routerLink="/facts">Back to your record</a></p>
    @if (loadError()) {
      <p role="alert" class="error">{{ loadError() }}</p>
      <button type="button" data-test="load-again" (click)="reload()">Try again</button>
    }
    <p role="status" data-test="done">{{ done() }}</p>
    @if (failure(); as f) {
      @if (!isShown(f.at)) {
        <p role="alert" class="error" data-test="failure" tabindex="-1">{{ f.text }}</p>
      }
    }
    @if (data(); as d) {
      @if (d.merges.length > 0) {
        <section aria-labelledby="merges-head">
          <h2 class="ruled" id="merges-head">In your record twice</h2>
          <p class="note">
            Achievements of both move under one. What the kept one leaves blank, and any further
            skills of a line, are added for your approval. What it states stays as it is.
          </p>
          @if (d.merges.length > 1) {
            <!-- a new button for other groups: the second click is about what the first one showed -->
            @for (key of [mergeKey()]; track key) {
              <app-confirm-button
                [label]="'Merge all ' + d.merges.length"
                question="Merge all of these?"
                keepLabel="Not now"
                [disabled]="busy()"
                (confirmed)="mergeAll()"
              />
            }
          }
          @for (group of d.merges; track group.keep.factId; let i = $index) {
            <div class="group" data-test="group" [attr.data-key]="group.keep.factId">
              <h3 [id]="'group-' + i" tabindex="-1">{{ name(group) }}</h3>
              <app-fact-changes
                [before]="group.keep.payload"
                [after]="group.merged"
                [beforeLabel]="nowLabel(group.keep)"
                afterLabel="After the merge"
              />
              @for (other of group.others; track other.factId; let at = $index) {
                @let gone = lost(group.merged, other.payload);
                <div data-test="double">
                  @if (gone.length > 0) {
                    <p>Not carried over from {{ doubleName(group, at) }}:</p>
                    <ul>
                      @for (field of gone; track field.name) {
                        <li>{{ field.name }}: {{ field.values.join('; ') }}</li>
                      }
                    </ul>
                  } @else {
                    <p class="note">
                      Everything {{ doubleName(group, at) }} states is in the result.
                    </p>
                  }
                </div>
              }
              <p data-test="outcome">
                @if (adds(group)) {
                  The merge makes this change wait for your approval in your record. Until then,
                  {{ group.keep.inUse ? 'what is in use now stays' : 'the fact isn’t used' }}.
                } @else {
                  The kept one doesn’t change;
                  {{ group.others.length > 1 ? 'the doubles go' : 'the double goes' }}.
                }
              </p>
              @if (moving(group); as count) {
                <p data-test="moves">
                  {{ count }} more {{ count === 1 ? 'fact' : 'facts' }} of the
                  {{ group.others.length > 1 ? 'doubles' : 'double' }}
                  {{ count === 1 ? 'moves' : 'move' }} under the kept one.
                </p>
              }
              @if (failure()?.at === group.keep.factId) {
                <p role="alert" class="error" data-test="failure" tabindex="-1">
                  {{ failure()!.text }}
                </p>
              }
              <button
                type="button"
                class="primary"
                data-test="merge"
                [attr.aria-describedby]="'group-' + i"
                [disabled]="busy()"
                (click)="merge($event, group)"
              >
                Merge
              </button>
            </div>
          }
        </section>
      }
      @if (d.merges.length > 0 || d.lines.length > 0 || d.toCompare > 0 || followed()) {
        <section aria-labelledby="lines-head">
          <h2 class="ruled" id="lines-head" tabindex="-1">Lines that may say the same</h2>
          @if (d.merges.length > 0) {
            <p class="note" data-test="merge-first">
              Merge these first, as lines are compared within one job or project.
            </p>
          }
          <div class="comparing" tabindex="-1" #comparing>
            @if (followed(); as id) {
              <app-run-status [runId]="id" (polled)="whileComparing()" (ended)="comparingEnded()" />
            }
            @if (offers()) {
              <app-model-note [tasks]="['find_doubles']" />
              <button
                type="button"
                data-test="find"
                [disabled]="busy() || !note()?.ready()"
                (click)="find()"
              >
                {{ d.run === null ? 'Compare my lines' : 'Compare the rest' }}
              </button>
              @if (findError()) {
                <p role="alert" class="error">{{ findError() }}</p>
              }
            }
          </div>
          @if (d.merges.length === 0) {
            @if (d.lines.length > 0) {
              <p class="note">Keeping one line of a pair stops using the other.</p>
            }
            @for (pair of d.lines; track version(pair); let i = $index) {
              <div class="pair" data-test="pair" [attr.data-key]="key(pair)">
                <h3 [id]="'pair-' + i" tabindex="-1">Two lines in {{ place(pair.first) }}</h3>
                <div class="sides">
                  @for (side of sides(pair); track side.fact.factId) {
                    <div data-test="line">
                      <p class="mark">{{ side.label }}, {{ use(side.fact) }}</p>
                      <p>{{ text(side.fact).main }}</p>
                      @for (detail of text(side.fact).details; track $index) {
                        <p class="note">{{ detail }}</p>
                      }
                    </div>
                  }
                </div>
                @if (failure()?.at === key(pair)) {
                  <p role="alert" class="error" data-test="failure" tabindex="-1">
                    {{ failure()!.text }}
                  </p>
                }
                <div class="actions">
                  <button
                    type="button"
                    data-test="keep-both"
                    [attr.aria-describedby]="'pair-' + i"
                    [disabled]="busy()"
                    (click)="keepBoth($event, pair)"
                  >
                    Keep both
                  </button>
                  @for (choice of choices; track choice.keep) {
                    <app-confirm-button
                      [attr.data-test]="'keep-' + choice.keep"
                      [label]="choice.label"
                      [question]="choice.question"
                      keepLabel="Not now"
                      [describedBy]="'pair-' + i"
                      [disabled]="busy()"
                      (confirmed)="decide(pair, choice.keep)"
                    />
                  }
                </div>
              </div>
            }
          }
        </section>
      }
      @if (d.merges.length === 0 && d.lines.length === 0 && d.toCompare === 0) {
        <p data-test="none" tabindex="-1">Nothing is in your record twice.</p>
        <p>
          <a routerLink="/facts/gaps">Fill the gaps</a> or go back to
          <a routerLink="/facts">your record</a>.
        </p>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: 60rem;
      overflow-wrap: anywhere;
    }
    section {
      margin-top: var(--space-4);
    }
    // one block for each group and each pair
    .group,
    .pair {
      padding: var(--space-3) 0;
      border-bottom: 1px solid var(--line);
    }
    h3 {
      margin-top: 0;
    }
    // the live region stays in the page while it says nothing
    [data-test='done']:empty {
      margin: 0;
    }
    [data-test='double'] p {
      margin: 0 0 var(--space-1);
    }
    [data-test='double'] ul {
      margin: 0 0 var(--space-2);
    }
    .mark {
      color: var(--quiet);
      font-size: var(--step--1);
      font-weight: 600;
    }
    .sides {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--space-3);
      margin-bottom: var(--space-3);
    }
    // the rule beside a line, as on the record
    .sides > div {
      padding-left: var(--space-3);
      border-left: 3px solid var(--line);
    }
    .sides p {
      margin: 0 0 var(--space-1);
    }
    .comparing:empty {
      display: none;
    }
    @media (max-width: 48rem) {
      .sides {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
})
export class DoublesPage {
  private readonly api = inject(FactsApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly comparing = viewChild<ElementRef<HTMLElement>>('comparing');
  protected readonly note = viewChild(ModelNote);
  private left = false;

  private record: FactsResponse = { containers: [], facts: [] };
  protected readonly data = signal<DoublesResponse | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly busy = signal(false);
  // why the last click did not work, and at which group or pair it was made
  protected readonly failure = signal<{ at: string | null; text: string } | null>(null);
  protected readonly done = signal<string | null>(null);
  protected readonly findError = signal<string | null>(null);
  // the comparison whose state is shown
  protected readonly followed = signal<string | null>(null);

  // the reads of the list: only the newest one is shown
  private reads = 0;
  private latest = Promise.resolve();
  private reading = false;

  // another for other groups or other versions of them
  protected readonly mergeKey = computed(() =>
    JSON.stringify((this.data()?.merges ?? []).map(requestOf)),
  );
  // offered once nothing is left to merge, while lines are not compared and none are being compared
  protected readonly offers = computed(() => {
    const data = this.data();
    return (
      data !== null &&
      data.merges.length === 0 &&
      data.toCompare > 0 &&
      (data.run === null || !OPEN.includes(data.run.status))
    );
  });

  // the choices that stop using a line, which can't be undone
  protected readonly choices: { keep: Keep; label: string; question: string }[] = [
    { keep: 'first', label: 'Keep the first', question: 'Stop using the second line?' },
    { keep: 'second', label: 'Keep the second', question: 'Stop using the first line?' },
  ];
  protected readonly key = pairKey;
  protected readonly version = versionOf;
  protected readonly lost = notCarried;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.left = true));
    void this.reload();
  }

  protected reload(): Promise<void> {
    this.latest = this.read(++this.reads);
    return this.latest;
  }

  // one that was overtaken ends when the newer one does, so what waits for it sees the newer list
  private async read(turn: number): Promise<void> {
    this.reading = true;
    let answer: [FactsResponse, DoublesResponse] | null = null;
    let problem: string | null = null;
    try {
      answer = await Promise.all([this.api.list(), this.api.doubles()]);
    } catch (error) {
      problem = errorText(error);
    }
    if (turn !== this.reads) {
      return this.latest;
    }
    this.reading = false;
    this.loadError.set(problem);
    if (answer === null) {
      return;
    }
    const [record, doubles] = answer;
    this.record = record;
    this.data.set(doubles);
    const { run, toCompare } = doubles;
    // a failed one says why, as long as there are lines that it left
    if (run && (OPEN.includes(run.status) || (run.status === 'failed' && toCompare > 0))) {
      this.followed.set(run.id);
    }
  }

  protected name({ keep }: Group): string {
    const { main } = factText(keep.payload);
    if (keep.payload.kind === 'accomplishment') {
      return `Line in ${this.place(keep)}: ${main}`;
    }
    const prefix = PREFIXES[keep.payload.kind];
    return prefix === undefined ? main : `${prefix}: ${main}`;
  }

  protected nowLabel(keep: DoubleFact): string {
    return this.use(keep) === 'in use, with a change that waits'
      ? 'Now, with a change that waits'
      : 'Now';
  }

  protected doubleName({ others }: Group, at: number): string {
    return others.length > 1 ? `double ${at + 1}` : 'the double';
  }

  // whether the merge proposes a change of the kept fact
  protected adds({ keep, merged }: Group): boolean {
    return !samePayload(keep.payload, merged);
  }

  // how many facts go under the kept job, project or school along with its doubles
  protected moving({ keep, others }: Group): number {
    if (!isHead(keep.payload.kind)) {
      return 0;
    }
    const from = new Set(others.map(({ containerId }) => containerId));
    from.delete(keep.containerId);
    const merged = new Set([keep, ...others].map(({ factId }) => factId));
    return this.record.facts.filter(
      (fact) => from.has(fact.containerId) && !merged.has(fact.id) && isLive(fact),
    ).length;
  }

  protected place({ containerId }: DoubleFact): string {
    return placeName(this.record, containerId) ?? 'your record';
  }

  protected text = ({ payload }: DoubleFact) => factText(payload);
  protected sides = ({ first, second }: Pair) => [
    { label: 'First', fact: first },
    { label: 'Second', fact: second },
  ];
  protected use({ factId, inUse }: DoubleFact): string {
    if (!inUse) {
      return 'not in use yet';
    }
    const fact = this.record.facts.find(({ id }) => id === factId);
    return fact?.newest.status === 'pending' ? 'in use, with a change that waits' : 'in use';
  }

  private keys(): string[] {
    const data = this.data();
    return [...(data?.merges.map(groupKey) ?? []), ...(data?.lines.map(pairKey) ?? [])];
  }

  protected isShown(at: string | null): boolean {
    const data = this.data();
    // pairs are not shown while something is left to merge
    const keys = data?.merges.length ? data.merges.map(groupKey) : this.keys();
    return at !== null && keys.includes(at);
  }

  private element(selector: string): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(selector);
  }

  // once the page shows it
  private focusLater(target: () => HTMLElement | null | undefined): void {
    if (!this.left) {
      afterNextRender(() => target()?.focus(), { injector: this.injector });
    }
  }

  // the heading of the next one that is still there, or else what follows
  private focusAfter(keys: string[], at: string): void {
    this.focusLater(
      () =>
        keys
          .slice(keys.indexOf(at) + 1)
          .map((key) => this.element(`[data-key="${key}"] h3`))
          .find((heading) => heading !== null) ??
        this.element('#lines-head') ??
        this.element('[data-test="none"]'),
    );
  }

  private begin(): void {
    this.busy.set(true);
    this.failure.set(null);
    this.done.set(null);
  }

  private fail(at: string | null, text: string): void {
    this.failure.set({ at, text });
    this.focusLater(() => this.element('[data-test="failure"]'));
  }

  // the second click of a double click may land on the next one, which the user hasn't seen
  protected merge(event: MouseEvent, group: Group): void {
    if (event.detail <= 1) {
      void this.act(groupKey(group), () => this.api.mergeDoubles(requestOf(group)));
    }
  }

  protected keepBoth(event: MouseEvent, pair: Pair): void {
    if (event.detail <= 1) {
      this.decide(pair, 'both');
    }
  }

  protected decide({ first, second }: Pair, keep: Keep): void {
    const shown = ({ factId, basedOnRevisionId, shownRevisionId }: DoubleFact) => ({
      factId,
      basedOnRevisionId,
      shownRevisionId,
    });
    void this.act(pairKey({ first, second }), () =>
      this.api.decideLines({ first: shown(first), second: shown(second), keep }),
    );
  }

  private async act(at: string, change: () => Promise<unknown>): Promise<void> {
    if (this.busy()) {
      return;
    }
    const keys = this.keys();
    this.begin();
    try {
      await change();
      await this.reload();
      this.focusAfter(keys, at);
    } catch (error) {
      // changed elsewhere: the list as it is now
      if (error instanceof HttpErrorResponse && error.status === 409) {
        await this.reload();
      }
      this.fail(at, errorText(error));
    }
    this.busy.set(false);
  }

  // Merges the groups that were shown at the click, one after another, up to the first that is refused
  protected async mergeAll(): Promise<void> {
    const groups = this.data()?.merges ?? [];
    if (this.busy()) {
      return;
    }
    this.begin();
    let merged = 0;
    let refusal: string | null = null;
    try {
      for (const group of groups) {
        await this.api.mergeDoubles(requestOf(group));
        merged += 1;
      }
    } catch (error) {
      refusal = errorText(error);
    }
    await this.reload();
    if (refusal === null) {
      this.done.set(`Merged all ${merged}.`);
      this.focusLater(() => this.element('#lines-head') ?? this.element('[data-test="none"]'));
    } else {
      this.fail(null, `Merged ${merged} of ${groups.length}. ${refusal}`);
    }
    this.busy.set(false);
  }

  protected async find(): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.findError.set(null);
    try {
      const { runId } = await this.api.findDoubles();
      // its own state is shown, also if it is over before the list is read
      this.followed.set(runId);
    } catch (error) {
      // 409: started elsewhere, and the page follows that one
      if (!(error instanceof HttpErrorResponse && error.status === 409)) {
        this.findError.set(errorText(error));
        this.busy.set(false);
        return;
      }
    }
    await this.reload();
    this.busy.set(false);
    // the button is gone
    this.focusLater(() => this.comparing()?.nativeElement);
  }

  protected whileComparing(): void {
    // a decision reads the list itself, and a slow read is not dropped for a newer one time after time
    if (!this.busy() && !this.reading) {
      void this.reload();
    }
  }

  protected comparingEnded(): void {
    // its buttons go with it
    if (this.comparing()?.nativeElement.contains(document.activeElement)) {
      this.focusLater(() => this.comparing()?.nativeElement);
    }
    void this.reload();
  }
}
