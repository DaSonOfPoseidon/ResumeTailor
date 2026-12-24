import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  computed,
  DestroyRef,
  inject,
  Injectable,
  Injector,
  signal,
} from '@angular/core';
import type {
  DraftResponse,
  DraftStatusResponse,
  FactResponse,
  FactsResponse,
  FinalizeResponse,
  ResumeDocument,
  RunResponse,
  Unit,
} from '@resumetailor/shared';
import { FactsApi } from '../facts/facts-api';
import { errorText } from '../shared/error-text';
import { DraftsApi } from './drafts-api';

export const SAVE_AFTER_MS = 800;
// while a check runs, its results come one line at a time
const CHECK_EVERY_MS = 4_000;

// What was typed in a line and isn't saved
export type Typed = {
  text: string;
  // the revision of the line that the text was typed over
  base: number;
  // the checks that had been given up when it was typed: saved after a later one, it asks for none
  since: number;
  // a text in conflict is saved only when the user says so
  state: 'waiting' | 'saving' | 'conflict' | 'failed';
  message: string | null;
};
type Run = DraftStatusResponse['verify'];

const isOpen = (run: Run) =>
  run !== null && ['queued', 'running', 'awaiting_user'].includes(run.status);
// as the API stores a line
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
export const CHANGED =
  'A line was changed somewhere else, so nothing was done. Look at it, then try again.';
export const entriesOf = (document: ResumeDocument) =>
  document.sections.flatMap((section) => section.entries);
export const unitsOf = ({ document }: DraftResponse) =>
  entriesOf(document).flatMap((entry) => entry.units);
const statusOf = (error: unknown) => (error instanceof HttpErrorResponse ? error.status : 0);
// refused: the draft, or the facts that the page offered, may have changed somewhere else
const stale = (error: unknown) => [404, 409, 422].includes(statusOf(error));

// As the API has it, a fact whose period starts after this month holds nothing yet: no entry, no line and no
// claim can rest on it. A year alone starts in January.
function started({ current }: FactResponse): boolean {
  const payload = current!.payload;
  const start = 'period' in payload ? payload.period?.start : null;
  return !start || start <= new Date().toISOString().slice(0, 7);
}

// The draft on the page. Every read and change of it goes through one queue, so each is sent with the revision
// that the last one answered with, and no older answer replaces a newer one.
@Injectable()
export class DraftStore {
  private readonly api = inject(DraftsApi);
  private readonly factsApi = inject(FactsApi);
  private readonly injector = inject(Injector);

  applicationId = '';
  readonly draft = signal<DraftResponse | null>(null);
  readonly facts = signal<FactsResponse | null>(null);
  readonly tailorRun = signal<Run>(null);
  readonly verifyRun = signal<Run>(null);
  readonly loaded = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly notice = signal('');
  readonly typed = signal<ReadonlyMap<string, Typed>>(new Map());

  readonly units = computed(() => {
    const draft = this.draft();
    return draft ? unitsOf(draft) : [];
  });
  // the lines that wait for an approval
  readonly openLines = computed(
    () => this.units().filter(({ id }) => !this.draft()!.truth[id]?.approvedAt).length,
  );
  readonly writing = computed(() => isOpen(this.tailorRun()));
  readonly checking = computed(() => isOpen(this.verifyRun()));
  // whether a check has a line to read: none reads a line whose facts don't hold
  readonly unchecked = computed(() =>
    this.units().some(({ id }) => {
      const codes = this.draft()!.truth[id]?.problems.map(({ code }) => code) ?? [];
      return codes.includes('not_checked') && !codes.includes('evidence_invalid');
    }),
  );
  // the facts that are in use now, by the revision that a line cites
  readonly inUse = computed(
    () =>
      new Map(
        (this.facts()?.facts ?? []).flatMap((fact): [string, FactResponse][] =>
          fact.status === 'active' && fact.current && started(fact)
            ? [[fact.current.id, fact]]
            : [],
        ),
      ),
  );

  private tail: Promise<unknown> = Promise.resolve();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  // a line was changed since a check was last asked for
  private edited = false;
  // how often the check that starts by itself was given up, by a cancel or with the unsaved text
  private givenUp = 0;
  // whether the page has said which model reads the lines that are checked
  private named = false;
  // counts the loads, so that what an earlier one brings changes nothing
  private loads = 0;
  // and the reads of the facts, which a load is not alone in making
  private factReads = 0;
  // the changes that are on their way, so that a second click sends none of them again
  private readonly sending = new Set<string>();

  constructor() {
    const poll = setInterval(() => {
      if (this.checking()) {
        // one that fails is followed by the next
        void this.queue(() => this.readDraft()).catch(() => undefined);
      }
    }, CHECK_EVERY_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(poll);
      void this.flush();
    });
  }

  async load(): Promise<void> {
    const turn = ++this.loads;
    const before = { tailor: this.tailorRun(), verify: this.verifyRun() };
    try {
      const [status] = await Promise.all([this.api.status(this.applicationId), this.readFacts()]);
      if (turn !== this.loads) {
        return;
      }
      if (status.draftId) {
        await this.queue(() => this.readDraft());
      }
      if (turn !== this.loads) {
        return;
      }
      // a run that was started while the draft was read is newer than the status
      if (this.tailorRun() === before.tailor) {
        this.tailorRun.set(status.tailor);
      }
      if (this.verifyRun() === before.verify) {
        this.verifyRun.set(status.verify);
      }
      this.loaded.set(true);
      this.loadError.set(null);
    } catch (error) {
      if (turn === this.loads) {
        this.loadError.set(errorText(error));
      }
    }
  }

  async ended(kind: 'tailor' | 'verify', status: RunResponse['status']): Promise<void> {
    const run = kind === 'tailor' ? this.tailorRun : this.verifyRun;
    const before = run();
    // a run that had ended before the page was loaded brings nothing new
    if (!before || before.status === status) {
      return;
    }
    run.set({ ...before, status });
    // the button that cancelled it is gone
    if (status === 'cancelled') {
      // nor is another check started by itself for what was changed, or typed, before now
      if (kind === 'verify') {
        this.giveUpCheck();
      }
      this.notice.set('Cancelled.');
      this.focus('notice');
    }
    await this.load();
    this.settled();
  }

  type(unitId: string, revision: number, text: string): void {
    const before = this.typed().get(unitId);
    const conflict = before?.state === 'conflict';
    this.set(unitId, {
      text,
      base: before?.base ?? revision,
      since: this.givenUp,
      state: conflict ? 'conflict' : 'waiting',
      message: null,
    });
    clearTimeout(this.timers.get(unitId));
    if (!conflict) {
      this.timers.set(
        unitId,
        setTimeout(() => void this.save(unitId), SAVE_AFTER_MS),
      );
    }
  }

  save(unitId: string): Promise<void> {
    clearTimeout(this.timers.get(unitId));
    return this.queue(() => this.send(unitId));
  }

  // Saves what waits. False when some text is still not saved.
  async flush(): Promise<boolean> {
    for (const unitId of this.typed().keys()) {
      void this.save(unitId);
    }
    await this.tail;
    return this.typed().size === 0;
  }

  // the user's answer to a conflict: their text goes over the one that is saved now
  saveMine(unitId: string): Promise<void> {
    const typed = this.typed().get(unitId);
    const unit = this.units().find(({ id }) => id === unitId);
    if (!typed || !unit) {
      return Promise.resolve();
    }
    this.set(unitId, { ...typed, base: unit.revision, since: this.givenUp, state: 'waiting' });
    return this.save(unitId);
  }

  // The user gives up all that isn't saved: none of it is sent or checked later
  discard(): void {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
    this.typed.set(new Map());
    this.giveUpCheck();
  }

  drop(unitId: string): void {
    this.forget(unitId);
    this.settled();
  }

  // Whether lines still say what the page shows now. What waits before a click may bring in a change from
  // elsewhere, and the click acts only on what the user saw.
  seen(lines: readonly Unit[]): (now: readonly Unit[]) => boolean {
    const shown = new Map(
      lines.map(({ id, text }) => [id, [text, oneLine(this.typed().get(id)?.text ?? text)]]),
    );
    return (now) => now.every(({ id, text }) => shown.get(id)?.includes(text));
  }

  // One change at the user's click, after what waits to be saved and after the clicks before it. A string
  // instead of the changed draft says why nothing was sent. `key` names the change.
  async act(
    key: string,
    done: string,
    request: (draft: DraftResponse) => Promise<DraftResponse | string>,
    focus?: string | ((draft: DraftResponse) => string),
  ): Promise<boolean> {
    if (this.sending.has(key)) {
      return false;
    }
    this.sending.add(key);
    this.error.set(null);
    this.notice.set('');
    let changed = false;
    try {
      await this.flush();
      await this.queue(async () => {
        const answer = await request(this.draft()!);
        if (typeof answer === 'string') {
          this.notice.set(answer);
        } else {
          this.draft.set(answer);
          this.notice.set(done);
          changed = true;
        }
      });
      if (focus) {
        this.focus(typeof focus === 'string' ? focus : focus(this.draft()!));
      }
    } catch (error) {
      if (stale(error)) {
        await this.queue(() => this.readAgain());
      }
      this.error.set(errorText(error));
    }
    this.sending.delete(key);
    return changed;
  }

  // Finalizes the draft as the page showed it at the click, after what waits to be saved. A string says why
  // nothing was sent.
  async finalize(): Promise<FinalizeResponse | string> {
    const { revision } = this.draft()!;
    await this.flush();
    return this.queue(async () => {
      if (this.typed().size > 0) {
        return 'Save or discard your unsaved text first.';
      }
      if (this.openLines() > 0) {
        return 'Nothing was finalized: a line has changed. Approve it again, then finalize.';
      }
      try {
        return await this.api.finalize(this.draft()!.id, revision);
      } catch (error) {
        if (stale(error)) {
          await this.readAgain();
        }
        throw error;
      }
    });
  }

  // a change that gives the checker something new to read
  async edit(...change: Parameters<DraftStore['act']>): Promise<void> {
    const since = this.givenUp;
    if (await this.act(...change)) {
      this.askForCheck(since);
      this.settled();
    }
  }

  // A check that starts by itself waits for the page to name the model that reads the lines
  allowChecks(named: boolean): void {
    this.named = named;
    this.settled();
  }

  async check(): Promise<void> {
    try {
      const { runId } = await this.api.verify(this.draft()!.id);
      this.verifyRun.set({ id: runId, status: 'queued' });
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  async tailorAgain(): Promise<void> {
    this.error.set(null);
    this.notice.set('');
    // the lines that were not edited are replaced, so a text that waits has to be saved first
    if (!(await this.flush())) {
      this.notice.set('Save or discard your unsaved text first.');
      return;
    }
    try {
      const { runId } = await this.api.tailor(this.applicationId);
      this.tailorStarted(runId);
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  tailorStarted(runId: string): void {
    this.tailorRun.set({ id: runId, status: 'queued' });
    this.focus('notice');
  }

  // once the page shows the change: what is focused may only then be there
  focus(id: string): void {
    afterNextRender(() => document.getElementById(id)?.focus(), { injector: this.injector });
  }

  // Starts a check once the edits have settled. An open one reads the draft again, and the API follows it with
  // another where that is too late.
  private settled(): void {
    const waiting = [...this.typed().values()].some(
      ({ state }) => state === 'waiting' || state === 'saving',
    );
    if (this.edited && this.named && !waiting && !this.checking()) {
      this.edited = false;
      if (this.unchecked()) {
        void this.check();
      }
    }
  }

  // for a change that the user made when `since` checks had been given up
  private askForCheck(since: number): void {
    if (since === this.givenUp) {
      this.edited = true;
    }
  }

  private giveUpCheck(): void {
    this.givenUp += 1;
    this.edited = false;
  }

  private forget(unitId: string): void {
    clearTimeout(this.timers.get(unitId));
    this.typed.update((all) => new Map([...all].filter(([id]) => id !== unitId)));
  }

  // however a text stops waiting, saved or not, the edits may have settled with it
  private async send(unitId: string): Promise<void> {
    await this.write(unitId);
    this.settled();
  }

  private async write(unitId: string): Promise<void> {
    const typed = this.typed().get(unitId);
    const draft = this.draft();
    const unit = this.units().find(({ id }) => id === unitId);
    if (!typed || !draft || typed.state === 'conflict') {
      return;
    }
    // a line that is gone keeps its text on the page, where it waits to be saved no longer
    if (!unit) {
      this.set(unitId, { ...typed, state: 'failed', message: null });
      return;
    }
    const text = oneLine(typed.text);
    if (text === unit.text) {
      this.forget(unitId);
      return;
    }
    if (text === '') {
      const message = 'A line can’t be empty. Remove it instead.';
      this.set(unitId, { ...typed, state: 'failed', message });
      return;
    }
    this.set(unitId, { ...typed, state: 'saving', message: null });
    try {
      const next = await this.api.updateUnit(draft.id, unitId, {
        expectedRevision: typed.base,
        text: typed.text,
        supportingFactRevisionIds: unit.supportingFactRevisionIds,
      });
      this.draft.set(next);
      // none, when the text was discarded while it was on its way
      const now = this.typed().get(unitId);
      if (now?.text === typed.text) {
        this.forget(unitId);
      } else if (now) {
        const base = unitsOf(next).find(({ id }) => id === unitId)?.revision ?? now.base;
        this.set(unitId, { ...now, base });
      }
      this.askForCheck((now ?? typed).since);
    } catch (error) {
      // changed or removed somewhere else
      const conflict = [404, 409].includes(statusOf(error));
      if (conflict) {
        await this.readDraft().catch(() => undefined);
      }
      const now = this.typed().get(unitId);
      // discarded while it was on its way
      if (!now) {
        return;
      }
      // saved after all, by a request whose answer was lost
      if (conflict && oneLine(now.text) === this.textOf(unitId)) {
        this.forget(unitId);
        return;
      }
      this.set(unitId, {
        ...now,
        state: conflict ? 'conflict' : 'failed',
        message: conflict ? null : errorText(error),
      });
    }
  }

  private textOf(unitId: string): string | undefined {
    return this.units().find(({ id }) => id === unitId)?.text;
  }

  private set(unitId: string, typed: Typed): void {
    this.typed.update((all) => new Map(all).set(unitId, typed));
  }

  private async readAgain(): Promise<void> {
    void this.readFacts().catch(() => undefined);
    await this.readDraft().catch(() => undefined);
  }

  private async readFacts(): Promise<void> {
    const turn = ++this.factReads;
    const facts = await this.factsApi.list();
    if (turn === this.factReads) {
      this.facts.set(facts);
    }
  }

  private async readDraft(): Promise<void> {
    this.draft.set(await this.api.draft(this.applicationId));
  }

  private queue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
