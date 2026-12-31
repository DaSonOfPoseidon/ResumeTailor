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
import {
  type FactPayload,
  type FactsResponse,
  type GapItem,
  type GapsResponse,
  type RunResponse,
  wordingsOf,
} from '@resumetailor/shared';
import { ModelNote } from '../applications/model-note';
import { ConfirmButton } from '../shared/confirm-button';
import { errorText } from '../shared/error-text';
import { RunStatus } from '../shared/run-status';
import { DATE_HINT, FactEditor } from './fact-editor';
import { factText } from './fact-text';
import { FactsApi } from './facts-api';
import {
  type Answers,
  answersFor,
  draftProblem,
  isChosen,
  leftOut,
  limitProblems,
  lineChanged,
  linkProblem,
  payloadOf,
  rebased,
  tickedDrafts,
  typedFields,
} from './gap-answers';
import { KIND_NAMES, placeName } from './new-fact';
import { ResultFields } from './result-fields';
import { blankResult, type ResultValues } from './result-values';

// the reading that goes on: the page follows it
const OPEN: readonly RunResponse['status'][] = ['queued', 'running', 'awaiting_user'];

// a line that has no suggestion yet, and could get one
const unread = ({ payload, gaps, suggestion }: GapItem) =>
  payload.kind === 'accomplishment' &&
  suggestion === null &&
  (gaps.includes('results') || gaps.includes('skills'));

type Editing = { payload: FactPayload; extra: ResultValues[] };

// Goes through the facts that lack something, one at a time: what their own words already say is ticked or
// offered, and the rest is asked for. One click saves and approves.
@Component({
  selector: 'app-gaps-page',
  imports: [RouterLink, ModelNote, RunStatus, ConfirmButton, FactEditor, ResultFields],
  template: `
    <h1>Fill the gaps</h1>
    <p><a routerLink="/facts">Back to your record</a></p>
    @if (loadError()) {
      <p role="alert" class="error">{{ loadError() }}</p>
      <button type="button" data-test="load-again" (click)="load()">Try again</button>
    }
    @if (items(); as all) {
      @if (all.length === 0) {
        <p data-test="none">Nothing is missing that the app asks for.</p>
      } @else {
        <p class="note">
          Analyses that you already ran don’t see these changes until you run them again.
        </p>
        @if (item(); as it) {
          <section
            class="reading"
            data-test="reading"
            tabindex="-1"
            aria-label="Your lines"
            #reading
          >
            @if (run(); as id) {
              <app-run-status
                [runId]="id"
                (polled)="whileReading()"
                (ended)="readingEnded($event)"
              />
            }
            @if (offersReading()) {
              <app-model-note [tasks]="['find_details']" />
              <button
                type="button"
                data-test="find"
                [disabled]="finding() || !note()?.ready()"
                (click)="find()"
              >
                {{ lastRun() === null ? 'Read my lines for details' : 'Read again' }}
              </button>
              @if (findError()) {
                <p role="alert" class="error">{{ findError() }}</p>
              }
            }
          </section>
          <h2 class="ruled" tabindex="-1" #heading>
            Item {{ index() + 1 }} of {{ all.length }}: {{ place(it) }}
          </h2>
          <div class="fact" data-test="fact-text">
            <p>{{ text(it).main }}</p>
            @for (detail of text(it).details; track $index) {
              <p class="note">{{ detail }}</p>
            }
          </div>
          @for (key of [it.factId]; track key) {
            @if (editing(); as e) {
              <app-fact-editor
                saveLabel="Save and approve"
                [payload]="e.payload"
                [extraResults]="e.extra"
                [busy]="busy()"
                [blocked]="stale()"
                [error]="error()"
                (save)="send($event)"
                (cancelled)="closeEditor()"
              />
            } @else {
              <form>
                @if (answers(); as a) {
                  @if (a.results.length + a.drafts.length > 0 || hasFound(a)) {
                    <fieldset>
                      <legend>Found in your words</legend>
                      @for (result of a.results; track result.metric.id; let i = $index) {
                        <label class="check">
                          <input
                            type="checkbox"
                            [checked]="result.ticked"
                            (change)="tickResult(i, box.checked)"
                            #box
                          />
                          {{ wording(result.metric) }}
                        </label>
                      }
                      @for (draft of a.drafts; track draft.values.id; let i = $index) {
                        <label class="check">
                          <input
                            type="checkbox"
                            [checked]="draft.ticked"
                            (change)="tickDraft(i, box.checked)"
                            #box
                          />
                          Please check: {{ draft.label }}
                        </label>
                        @if (draft.ticked) {
                          <app-result-fields
                            [result]="draft.values"
                            (changed)="setDraft(i, $event)"
                          />
                          @if (draftProblem(draft); as problem) {
                            <p role="status" class="error" data-test="draft-problem">
                              {{ problem }}
                            </p>
                          }
                        }
                      }
                      @for (skill of a.skills; track skill.name; let i = $index) {
                        @if (skill.found) {
                          <label class="check">
                            <input
                              type="checkbox"
                              [checked]="skill.ticked"
                              (change)="tickSkill(i, box.checked)"
                              #box
                            />
                            {{ skill.name }}
                          </label>
                        }
                      }
                    </fieldset>
                  }
                  @if (fields().length > 0 || it.gaps.includes('results')) {
                    <fieldset>
                      <legend>Only you know</legend>
                      @if (it.gaps.includes('results')) {
                        <p>Is there a number that shows how much, how many or how fast?</p>
                        <button
                          type="button"
                          data-test="add-result"
                          [disabled]="busy() || gone()"
                          (click)="edit(true)"
                        >
                          Add a result
                        </button>
                      }
                      @if (a.asksSkills) {
                        <div class="skills">
                          @for (skill of a.skills; track skill.name; let i = $index) {
                            @if (!skill.found) {
                              <label class="check">
                                <input
                                  type="checkbox"
                                  [checked]="skill.ticked"
                                  (change)="tickSkill(i, box.checked)"
                                  #box
                                />
                                {{ skill.name }}
                              </label>
                            }
                          }
                        </div>
                      }
                      <div class="fields typed">
                        @for (field of fields(); track field.key) {
                          <label>
                            {{ field.label }}
                            <input
                              [name]="field.key"
                              [placeholder]="field.example ? 'such as ' + field.example : ''"
                              [value]="a.typed[field.key] ?? ''"
                              (input)="typeIn(field.key, box.value)"
                              #box
                            />
                            @if (field.hint) {
                              <span class="note">{{ field.hint }}</span>
                            }
                          </label>
                        }
                      </div>
                      @if (asksDates()) {
                        <p class="note">{{ dateHint }}. Write "present" for what still goes on.</p>
                      }
                    </fieldset>
                  }
                }
                @for (problem of problems(); track problem) {
                  <p class="error">{{ problem }}</p>
                }
                @if (error()) {
                  <p role="alert" class="error">{{ error() }}</p>
                }
                @if (waiting(it)) {
                  <p class="note">This fact still waits for your approval. Saving approves it.</p>
                }
                <div class="actions">
                  <button
                    type="submit"
                    class="primary"
                    data-test="save"
                    [disabled]="!canSave()"
                    (click)="save($event)"
                  >
                    Save and approve
                  </button>
                  <button type="button" data-test="skip" [disabled]="busy()" (click)="skip($event)">
                    Skip
                  </button>
                  <app-confirm-button
                    label="Nothing to add"
                    question="Don’t ask about this again?"
                    keepLabel="Keep asking"
                    [disabled]="busy() || gone()"
                    (click)="keep()"
                    (confirmed)="dismiss()"
                  />
                  <button
                    type="button"
                    class="plain"
                    data-test="edit"
                    [disabled]="busy() || gone()"
                    (click)="edit(false)"
                  >
                    Edit everything
                  </button>
                </div>
              </form>
            }
          }
        } @else {
          <h2 class="ruled" tabindex="-1" #heading>That was the last one</h2>
          <p data-test="filled">You filled {{ filled() }} of {{ all.length }}.</p>
          <a routerLink="/facts" class="button primary">Back to your record</a>
        }
      }
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: 42rem;
      overflow-wrap: anywhere;
    }
    .reading:empty {
      display: none;
    }
    // the fact as it stands, apart from the fields that add to it
    .fact {
      padding: var(--space-3);
      margin-bottom: var(--space-4);
      border-radius: 6px;
      background: var(--raised);
    }
    .fact p {
      margin: 0;
    }
    .fact p:first-child {
      font-size: var(--step-1);
    }
    .skills {
      display: flex;
      flex-wrap: wrap;
      column-gap: var(--space-3);
      margin-top: var(--space-3);
    }
    app-fact-editor {
      display: block;
    }
    // a hint under one field leaves the field beside it where it is
    .typed {
      align-items: start;
    }
  `,
})
export class GapsPage {
  private readonly api = inject(FactsApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly reading = viewChild<ElementRef<HTMLElement>>('reading');
  protected readonly note = viewChild(ModelNote);
  private left = false;

  protected readonly dateHint = DATE_HINT;
  protected readonly draftProblem = draftProblem;

  private record: FactsResponse = { containers: [], facts: [] };
  // the facts that lacked something when the page was opened: it goes through these
  protected readonly items = signal<GapItem[] | null>(null);
  protected readonly index = signal(0);
  protected readonly item = computed((): GapItem | null => this.items()?.[this.index()] ?? null);
  protected readonly answers = signal<Answers | null>(null);
  // what is said about a refused save once the editor is closed
  private afterEditor: string | null = null;
  // once the user did something with the item, what a reading finds no longer changes it
  private touched = false;
  protected readonly editing = signal<Editing | null>(null);
  protected readonly filled = signal(0);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly loadError = signal<string | null>(null);
  // the fact of this item has nothing left to fill: it was changed or retired elsewhere
  protected readonly gone = signal(false);
  // the open editor holds the fact as it was before a change elsewhere, which saving it would undo
  protected readonly stale = signal(false);

  // the reading that is followed
  protected readonly run = signal<string | null>(null);
  protected readonly lastRun = signal<RunResponse['status'] | null>(null);
  protected readonly finding = signal(false);
  protected readonly findError = signal<string | null>(null);

  // offered while lines ahead are unread, and none is being read
  protected readonly offersReading = computed(() => {
    const status = this.lastRun();
    return (
      (status === null || !OPEN.includes(status)) &&
      (this.items() ?? []).slice(this.index()).some(unread)
    );
  });

  protected readonly fields = computed(() => {
    const [item, answers] = [this.item(), this.answers()];
    return item && answers ? typedFields(item, answers) : [];
  });
  protected readonly asksDates = computed(() =>
    this.fields().some(({ key }) => key === 'start' || key === 'end'),
  );
  protected readonly problems = computed(() => {
    const [item, answers] = [this.item(), this.answers()];
    if (!item || !answers) {
      return [];
    }
    const link = linkProblem(item, answers);
    return [...(link === null ? [] : [link]), ...limitProblems(item, answers)];
  });
  protected readonly canSave = computed(() => {
    const [item, answers] = [this.item(), this.answers()];
    return (
      item !== null &&
      answers !== null &&
      !this.busy() &&
      !this.gone() &&
      isChosen(item, answers) &&
      this.problems().length === 0 &&
      answers.drafts.every((draft) => draftProblem(draft) === null)
    );
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.left = true));
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const [record, gaps] = await Promise.all([this.api.list(), this.api.gaps()]);
      this.record = record;
      this.items.set(gaps.items);
      this.follow(gaps.run);
      this.show(0);
    } catch (error) {
      this.loadError.set(errorText(error));
    }
  }

  protected text = ({ payload }: GapItem) => factText(payload);
  protected place({ containerId, payload }: GapItem): string {
    return placeName(this.record, containerId) ?? KIND_NAMES[payload.kind];
  }
  protected wording = (metric: Parameters<typeof wordingsOf>[0]) => wordingsOf(metric)[0];
  protected hasFound = ({ skills }: Answers) => skills.some(({ found }) => found);
  protected waiting({ factId }: GapItem): boolean {
    return this.record.facts.find(({ id }) => id === factId)?.newest.status === 'pending';
  }

  private show(index: number): void {
    this.index.set(index);
    const item = this.item();
    this.answers.set(item && answersFor(item, this.record.facts));
    this.touched = false;
    this.editing.set(null);
    this.error.set(null);
    this.gone.set(false);
    this.stale.set(false);
  }

  private next(): void {
    this.show(this.index() + 1);
    this.focusLater(() => this.heading());
  }

  // once the page shows it
  private focusLater(target: () => ElementRef<HTMLElement> | undefined): void {
    if (!this.left) {
      afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
    }
  }

  private change(change: (answers: Answers) => Partial<Answers>): void {
    this.touched = true;
    this.answers.update((answers) => answers && { ...answers, ...change(answers) });
  }

  // a question that is being answered is about the item as it is shown
  protected keep(): void {
    this.touched = true;
  }

  protected tickResult(index: number, ticked: boolean): void {
    this.change(({ results }) => ({
      results: results.map((r, i) => (i === index ? { ...r, ticked } : r)),
    }));
  }
  protected tickDraft(index: number, ticked: boolean): void {
    this.change(({ drafts }) => ({
      drafts: drafts.map((d, i) => (i === index ? { ...d, ticked } : d)),
    }));
  }
  protected setDraft(index: number, values: Partial<ResultValues>): void {
    this.change(({ drafts }) => ({
      drafts: drafts.map((d, i) =>
        i === index ? { ...d, edited: true, values: { ...d.values, ...values } } : d,
      ),
    }));
  }
  protected tickSkill(index: number, ticked: boolean): void {
    this.change(({ skills }) => ({
      skills: skills.map((s, i) => (i === index ? { ...s, ticked } : s)),
    }));
  }
  protected typeIn(key: string, value: string): void {
    this.change(({ typed }) => ({ typed: { ...typed, [key]: value } }));
  }

  // the whole fact, with what was chosen so far, and with a result to fill in if one was asked for
  protected edit(addResult: boolean): void {
    const [item, answers] = [this.item(), this.answers()];
    if (!item || !answers) {
      return;
    }
    this.touched = true;
    this.error.set(null);
    this.editing.set({
      payload: payloadOf(item, answers, { drafts: false }),
      extra: [...tickedDrafts(answers), ...(addResult ? [blankResult()] : [])],
    });
    afterNextRender(
      () => {
        const fields = this.host.nativeElement.querySelectorAll<HTMLElement>(
          addResult
            ? 'app-fact-editor select[name="type"]'
            : 'app-fact-editor textarea, app-fact-editor input',
        );
        fields[addResult ? fields.length - 1 : 0]?.focus();
      },
      { injector: this.injector },
    );
  }

  protected closeEditor(): void {
    this.editing.set(null);
    this.error.set(this.stale() ? this.afterEditor : null);
    this.stale.set(false);
    this.focusLater(() => this.heading());
  }

  // the second click of a double click may land on the next item, which the user hasn't seen
  protected save(event: MouseEvent): void {
    event.preventDefault();
    const [item, answers] = [this.item(), this.answers()];
    if (event.detail > 1 || !item || !answers || !this.canSave()) {
      return;
    }
    void this.send(payloadOf(item, answers));
  }

  protected skip(event: MouseEvent): void {
    if (event.detail <= 1 && !this.busy()) {
      this.next();
    }
  }

  protected send(payload: FactPayload): Promise<void> {
    return this.act(async (item) => {
      await this.api.fill(item.factId, {
        basedOnRevisionId: item.basedOnRevisionId,
        payload,
        dismiss: [],
      });
      this.filled.update((n) => n + 1);
      // for the skills of the items to come; the fact is saved also if this fails
      this.record = await this.api.list().catch(() => this.record);
    });
  }

  protected dismiss(): Promise<void> {
    return this.act((item) => this.api.dismissGaps(item.factId, item.gaps));
  }

  // Changes the item's fact and goes on. A refusal keeps the item, with what was ticked and typed.
  private async act(change: (item: GapItem) => Promise<unknown>): Promise<void> {
    const item = this.item();
    if (this.busy() || !item) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      await change(item);
      this.next();
    } catch (error) {
      const conflict = error instanceof HttpErrorResponse && error.status === 409;
      this.stale.set(conflict && this.editing() !== null);
      this.error.set(conflict ? await this.reloadItem(item, errorText(error)) : errorText(error));
    }
    this.busy.set(false);
  }

  // After a refusal for a change elsewhere: the fact as it is now, under what was ticked and typed. It returns
  // what to say where the save was made.
  private async reloadItem(item: GapItem, refusal: string): Promise<string> {
    try {
      const [record, gaps] = await Promise.all([this.api.list(), this.api.gaps()]);
      this.record = record;
      const found = gaps.items.find((other) => other.factId === item.factId);
      if (!found) {
        this.gone.set(true);
        const why = `${refusal}. It lacks nothing more that is asked for, or it was retired`;
        this.afterEditor = `${why}: go on with Skip.`;
        return this.stale() ? `${why}: discard this form, then go on with Skip.` : this.afterEditor;
      }
      this.touched = true;
      this.items.update((all) =>
        all!.map((other) => (other.factId === item.factId ? found : other)),
      );
      this.afterEditor = this.rebase(item, found, refusal);
      return this.stale()
        ? `${refusal}. It is shown above as it is now. This form holds it as it was, so it can’t be saved: copy what you need, then discard this form.`
        : this.afterEditor;
    } catch (error) {
      this.afterEditor = `${refusal}. ${errorText(error)}`;
      return this.afterEditor;
    }
  }

  // Puts the answers on the newer version, and says what of them stays
  private rebase(was: GapItem, is: GapItem, refusal: string): string {
    const before = this.answers()!;
    const after = rebased(before, was, is);
    this.answers.set(after);
    const dropped = leftOut(before, after, was, is).map((label) => `“${label}”`);
    const typed =
      dropped.length === 0
        ? ' and what you typed is kept.'
        : `. What you typed under ${dropped.join(' and ')} is left out, as it isn’t asked for any more.`;
    const read = lineChanged(was, is)
      ? ' The line itself was changed, so nothing that was read from the old one is ticked any more.'
      : '';
    return `${refusal}. It is shown as it is now${dropped.length === 0 ? ',' : ''}${typed}${read}`;
  }

  private follow(run: GapsResponse['run']): void {
    this.lastRun.set(run?.status ?? null);
    // a failed one says why, as long as there are lines that it left unread
    const followed =
      run !== null &&
      (OPEN.includes(run.status) || (run.status === 'failed' && (this.items() ?? []).some(unread)));
    this.run.set(followed ? run.id : null);
  }

  protected async find(): Promise<void> {
    if (this.finding()) {
      return;
    }
    this.finding.set(true);
    this.findError.set(null);
    try {
      const { runId } = await this.api.findDetails();
      this.follow({ id: runId, status: 'queued' });
      // the button is gone
      this.focusLater(() => this.reading());
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 409) {
        // started elsewhere: the page follows that one
        await this.takeSuggestions();
        this.focusLater(() => this.reading());
      } else {
        this.findError.set(errorText(error));
      }
    }
    this.finding.set(false);
  }

  // suggestions that came for lines that had none, also for the item on the screen if nothing was done with it
  private async takeSuggestions(): Promise<void> {
    let gaps: GapsResponse;
    try {
      gaps = await this.api.gaps();
    } catch (error) {
      this.findError.set(errorText(error));
      return;
    }
    this.findError.set(null);
    const shown = this.item();
    this.items.update((all) =>
      all!.map((item) => {
        // of the very version that is shown: a pending one that was rejected shows the one in use instead
        const read = gaps.items.find(
          (other) =>
            other.factId === item.factId &&
            other.basedOnRevisionId === item.basedOnRevisionId &&
            JSON.stringify(other.payload) === JSON.stringify(item.payload),
        );
        return item.suggestion === null && read?.suggestion
          ? { ...item, suggestion: read.suggestion }
          : item;
      }),
    );
    const item = this.item();
    if (item && item !== shown && !this.touched && !this.busy()) {
      this.answers.set(answersFor(item, this.record.facts));
    }
    // one that goes on, also in place of an ended one that is still shown
    if (gaps.run && OPEN.includes(gaps.run.status) && gaps.run.id !== this.run()) {
      this.follow(gaps.run);
    }
  }

  protected whileReading(): void {
    this.lastRun.set('running');
    const item = this.item();
    if (item && unread(item) && !this.touched) {
      void this.takeSuggestions();
    }
  }

  protected async readingEnded(status: RunResponse['status']): Promise<void> {
    // its buttons go with it
    if (this.reading()?.nativeElement.contains(document.activeElement)) {
      this.focusLater(() => this.reading());
    }
    const ended = this.run();
    // first what it found, so that reading again is offered only for what it left
    await this.takeSuggestions();
    // another one can be followed by now
    if (this.run() === ended) {
      this.lastRun.set(status);
    }
  }
}
