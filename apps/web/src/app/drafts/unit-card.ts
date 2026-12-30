import {
  afterRenderEffect,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  backingFacts,
  type Claim,
  type FactResponse,
  type ResumeEntry,
  type SuggestionResponse,
  type Unit,
  wordingsOf,
} from '@resumetailor/shared';
import { factText, metricText } from '../facts/fact-text';
import { ConfirmButton } from '../shared/confirm-button';
import { CHANGED, DraftStore, entriesOf, oneLine } from './draft-store';
import { DraftsApi } from './drafts-api';

const REASONS: Record<Claim['status'], string> = {
  supported: 'is not tied to a fact of this line',
  exaggerated: 'says more than the facts show',
  unsupported: 'is not shown by the facts',
};

const accomplishmentOf = (fact: FactResponse) => {
  const payload = fact.current?.payload;
  return payload?.kind === 'accomplishment' ? payload : null;
};

// One line of the resume, beside what stands against it
@Component({
  selector: 'app-unit-card',
  imports: [ConfirmButton],
  template: `
    <div class="mark">
      <span data-test="badge">{{ badge().word }}</span>
      @if (quoted()) {
        <span>Quoted as written</span>
      }
    </div>
    <div class="body">
      @if (compact()) {
        <p class="name">{{ unit().text }}</p>
        @for (problem of problems(); track $index) {
          <p class="note why" data-test="problem">{{ problem.message }}</p>
        }
      } @else {
        <textarea
          #field
          rows="2"
          maxlength="1000"
          [attr.aria-label]="label()"
          [readOnly]="quoted() || skill() || store.writing()"
          (input)="store.type(unit().id, unit().revision, field.value)"
          (blur)="store.save(unit().id)"
          (keydown.enter)="$event.preventDefault()"
        ></textarea>
        <p class="note saving" role="status" data-test="save-state">
          @if (typed()?.state === 'saving') {
            Saving…
          } @else if (typed()?.state === 'failed') {
            Not saved. {{ typed()!.message }}
          }
        </p>
        @if (typed()?.state === 'conflict') {
          <div class="box" role="alert" data-test="conflict">
            <p>This line was changed somewhere else, so your text is not saved. It now says:</p>
            <blockquote>{{ unit().text }}</blockquote>
            <div class="actions">
              <button type="button" data-test="save-mine" (click)="store.saveMine(unit().id)">
                Save my text
              </button>
              <button type="button" data-test="drop-mine" (click)="store.drop(unit().id)">
                Use the saved text
              </button>
            </div>
          </div>
        }
        @for (problem of problems(); track $index) {
          <p [class]="problem.code === 'not_checked' ? 'note' : 'problem'" data-test="problem">
            {{ problem.message }}
          </p>
        }
        @for (warning of warnings(); track $index) {
          <p class="note">{{ warning.message }}</p>
        }
        @for (item of claims(); track item.at) {
          @if (item.claim.flagged) {
            <div class="box" data-test="claim">
              <p>“{{ item.claim.text }}” {{ reasons[item.claim.status] }}.</p>
              <p class="note">{{ item.claim.explanation }}</p>
              <details>
                <summary>Point to the fact that backs it up</summary>
                @for (fact of backing(); track fact.revisionId) {
                  <div class="choice" data-test="backing">
                    <p>{{ fact.line }}</p>
                    <button
                      type="button"
                      data-test="back-fact"
                      (click)="clear(item, fact.revisionId, null)"
                    >
                      This fact backs it up
                    </button>
                    @for (result of fact.results; track result.id) {
                      <p class="note">{{ result.text }}</p>
                      <button
                        type="button"
                        data-test="back-result"
                        (click)="clear(item, fact.revisionId, result.id)"
                      >
                        This result backs it up
                      </button>
                    }
                  </div>
                } @empty {
                  <p>No fact of this entry can clear it. Change the line.</p>
                }
              </details>
            </div>
          } @else if (item.claim.clearedBy) {
            <p class="note">“{{ item.claim.text }}”: you pointed to a fact that backs this up.</p>
          }
        }
        @for (suggestion of suggestions(); track suggestion.id) {
          <div class="box" data-test="suggestion">
            <p class="note">New text, written after you changed this line:</p>
            <blockquote>{{ suggestion.text }}</blockquote>
            <p class="note">Yours: {{ unit().text }}</p>
            <div class="actions">
              <span data-test="use-this">
                <app-confirm-button
                  label="Use this"
                  question="Replace your text with the new one?"
                  [disabled]="locked()"
                  (confirmed)="accept(suggestion)"
                />
              </span>
              <button
                type="button"
                data-test="keep-mine"
                [disabled]="locked()"
                (click)="discard(suggestion)"
              >
                Keep mine
              </button>
            </div>
          </div>
        }
        <details data-test="cited">
          <summary>Facts it rests on ({{ cited().length }})</summary>
          @for (fact of cited(); track $index) {
            @if (fact) {
              <p>{{ fact.line }}</p>
              @for (result of fact.results; track result.id) {
                <p class="note">Result: {{ result.text }}</p>
              }
            } @else {
              <p class="note">A fact that this line cites has changed or is no longer used.</p>
            }
          }
        </details>
        @if (!quoted() && !store.writing() && wordings().length > 0) {
          <details>
            <summary>Insert a result</summary>
            <div class="actions">
              @for (words of wordings(); track words) {
                <button type="button" data-test="insert" (click)="insert(words)">
                  {{ words }}
                </button>
              }
            </div>
          </details>
        }
      }
      <div class="actions">
        @if (!truth().approvedAt && truth().problems.length === 0) {
          <button
            type="button"
            class="primary"
            data-test="approve"
            [disabled]="locked()"
            (click)="approve()"
          >
            Approve
          </button>
        }
        @if (compact()) {
          <button
            type="button"
            data-test="more"
            [attr.aria-expanded]="open()"
            [attr.aria-label]="'More: move or remove ' + unit().text"
            (click)="open.set(!open())"
          >
            More
          </button>
        }
        @if (!compact() || open()) {
          <button
            type="button"
            data-test="up"
            [disabled]="locked() || position() === 0"
            (click)="move(-1)"
          >
            Move up
          </button>
          <button
            type="button"
            data-test="down"
            [disabled]="locked() || position() === entry().units.length - 1"
            (click)="move(1)"
          >
            Move down
          </button>
          <span data-test="remove">
            <app-confirm-button
              label="Remove"
              question="Remove this line?"
              [disabled]="locked()"
              (confirmed)="remove()"
            />
          </span>
        }
      </div>
    </div>
  `,
  // the margin of the proof sheet: how the line stands, in a word and in the kind of rule beside it
  styles: `
    :host {
      --mark: var(--quiet);
      display: grid;
      grid-template-columns: 6rem minmax(0, 1fr);
      gap: var(--space-3);
      margin-bottom: var(--space-4);
    }
    .mark {
      display: flex;
      flex-direction: column;
      color: var(--mark);
      font-weight: 650;
      text-align: right;
    }
    .body {
      padding-left: var(--space-3);
      border-left: 4px dotted var(--mark);
    }
    // a skill is one row of a list: its state, its name and what can be done
    :host.compact {
      margin-bottom: 0;
    }
    :host.compact .body {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2) var(--space-3);
      align-items: center;
      padding-block: var(--space-1);
    }
    .name {
      flex: 1 1 6rem;
      margin: 0;
      font-weight: 600;
    }
    // under the name and the buttons, which stay on one line
    .why {
      order: 1;
      flex-basis: 100%;
      margin: 0;
    }
    :host.approved {
      --mark: var(--in-use);
    }
    :host.ready {
      --mark: var(--action);
    }
    :host.look {
      --mark: var(--waiting);
    }
    :host.approved .body {
      border-left-style: solid;
    }
    :host.ready .body {
      border-left: 6px double var(--mark);
    }
    :host.look .body {
      border-left-style: dashed;
    }
    textarea {
      field-sizing: content;
      margin: 0;
    }
    textarea[readonly] {
      border-style: dashed;
      background: transparent;
    }
    p {
      margin: 0 0 var(--space-2);
      overflow-wrap: anywhere;
    }
    blockquote {
      margin: 0 0 var(--space-2);
      overflow-wrap: anywhere;
    }
    .problem {
      color: var(--problem);
    }
    // holds its line, so that nothing below moves when a save starts
    .saving {
      min-height: 1.5em;
    }
    .box {
      padding: var(--space-2) var(--space-3);
      margin-bottom: var(--space-2);
      border-radius: 6px;
      background: var(--raised);
    }
    .choice {
      padding-top: var(--space-2);
      border-top: 1px solid var(--line);
    }
    details {
      margin-bottom: var(--space-2);
    }
    .actions button {
      text-align: left;
    }
    @media (max-width: 30rem) {
      // the row of a skill keeps its mark beside it, in less room
      :host.compact {
        grid-template-columns: 5rem minmax(0, 1fr);
      }
      :host:not(.compact) {
        grid-template-columns: minmax(0, 1fr);
        gap: var(--space-1);
      }
      :host:not(.compact) .mark {
        flex-direction: row;
        gap: var(--space-3);
        text-align: left;
      }
    }
  `,
  host: {
    '[id]': "'unit-' + unit().id",
    '[class]': 'badge().state',
    '[class.compact]': 'compact()',
    tabindex: '-1',
    role: 'group',
    '[attr.aria-label]': 'label()',
    'data-test': 'unit',
  },
})
export class UnitCard {
  protected readonly store = inject(DraftStore);
  private readonly api = inject(DraftsApi);

  readonly unit = input.required<Unit>();
  readonly entry = input.required<ResumeEntry>();
  readonly position = input.required<number>();

  // there is none in the row of a skill
  private readonly field = viewChild<ElementRef<HTMLTextAreaElement>>('field');
  protected readonly reasons = REASONS;

  // a skill comes from the record, so there is nothing to type over it
  protected readonly skill = computed(() => this.unit().kind === 'skill_item');
  protected readonly label = computed(() =>
    this.skill()
      ? `Skill ${this.unit().text}`
      : `Line ${this.position() + 1} of ${this.entry().title ?? this.entry().org ?? 'Skills'}`,
  );
  protected readonly typed = computed(() => this.store.typed().get(this.unit().id));
  protected readonly truth = computed(() => this.store.draft()!.truth[this.unit().id]!);
  protected readonly locked = computed(() => this.store.writing());
  private readonly facts = computed(() =>
    this.unit().supportingFactRevisionIds.map((id) => this.store.inUse().get(id)),
  );
  // a line that is only quoted is used word for word, or not at all
  protected readonly quoted = computed(() =>
    this.facts().some((fact) => {
      const payload = fact && accomplishmentOf(fact);
      return payload?.use === 'quote_only' && payload.text === this.unit().text;
    }),
  );
  protected readonly badge = computed(() => {
    const { approvedAt, problems } = this.truth();
    const typed = this.typed();
    const changed = typed !== undefined && oneLine(typed.text) !== this.unit().text;
    if (problems.some(({ code }) => code !== 'not_checked')) {
      return { state: 'look', word: 'Needs a look' };
    }
    if (changed || problems.length > 0) {
      const word = this.store.checking() && !changed ? 'Checking' : 'Not checked yet';
      return { state: 'unchecked', word };
    }
    if (approvedAt) {
      return { state: 'approved', word: 'Approved' };
    }
    return this.warnings().length > 0
      ? { state: 'look', word: 'Needs a look' }
      : { state: 'ready', word: 'Ready' };
  });
  // a flagged claim is shown with what can be done about it, and a running check says itself
  protected readonly problems = computed(() =>
    this.truth().problems.filter(
      ({ code }) => code !== 'claim_flagged' && !(code === 'not_checked' && this.store.checking()),
    ),
  );
  protected readonly warnings = computed(() =>
    (this.store.draft()!.checks[this.unit().id] ?? []).filter(
      ({ severity }) => severity === 'warning',
    ),
  );
  protected readonly claims = computed(() =>
    (this.truth().claims ?? []).map((claim, at) => ({ claim, at })),
  );
  protected readonly suggestions = computed(() =>
    this.store.draft()!.suggestions.filter(({ unitId }) => unitId === this.unit().id),
  );
  protected readonly cited = computed(() => this.facts().map((fact) => fact && this.shown(fact)));
  // what the API takes as evidence for a flag
  protected readonly backing = computed(() => {
    const { id, supportingFactRevisionIds: cited } = this.unit();
    // more evidence mends neither of these, so the API would refuse every choice
    const stuck = (this.store.draft()!.checks[id] ?? []).some(
      ({ code }) => code === 'evidence_invalid' || code === 'quote_changed',
    );
    const inUse = [...this.store.inUse()].map(([revisionId, fact]) => ({
      revisionId,
      containerId: fact.containerId,
      payload: fact.current!.payload,
      fact,
    }));
    return stuck
      ? []
      : backingFacts(cited, this.entry().containerId, inUse).map(({ fact }) => this.shown(fact));
  });
  protected readonly wordings = computed(() => [
    ...new Set(
      this.facts().flatMap((fact) =>
        ((fact && accomplishmentOf(fact)?.metrics) || []).flatMap(wordingsOf),
      ),
    ),
  ]);

  // a skill is a row, until something stands against it
  protected readonly compact = computed(
    () => this.skill() && this.badge().state !== 'look' && this.suggestions().length === 0,
  );
  // whether the row of a skill shows its other buttons
  protected readonly open = signal(false);

  constructor() {
    // not a binding: a saved text comes back trimmed, which must not move the cursor of someone who types on
    afterRenderEffect(() => {
      const field = this.field()?.nativeElement;
      const text = this.typed()?.text ?? this.unit().text;
      if (field && (field !== document.activeElement || oneLine(field.value) !== oneLine(text))) {
        field.value = text;
      }
    });
  }

  private shown(fact: FactResponse) {
    return {
      revisionId: fact.current!.id,
      line: factText(fact.current!.payload).main,
      results: (accomplishmentOf(fact)?.metrics ?? []).map((metric) => ({
        id: metric.id,
        text: metricText(metric),
      })),
    };
  }

  // where the cursor is, or was last
  protected insert(words: string): void {
    const field = this.field()!.nativeElement;
    const before = field.value.slice(0, field.selectionStart).trimEnd();
    const after = field.value.slice(field.selectionEnd).trimStart();
    const gap = after === '' || /^[.,;:)]/.test(after) ? '' : ' ';
    field.value = `${before}${before === '' ? '' : ' '}${words}${gap}${after}`;
    this.store.type(this.unit().id, this.unit().revision, field.value);
    field.focus();
  }

  protected approve(): void {
    const { id } = this.unit();
    const saw = this.store.seen([this.unit()]);
    void this.store.act(
      `approve:${id}`,
      'Line approved.',
      async (draft) => {
        const unit = this.store.units().find((one) => one.id === id);
        if (
          !unit ||
          !saw([unit]) ||
          this.store.typed().has(id) ||
          draft.truth[id]!.problems.length > 0
        ) {
          return 'Nothing was approved. A changed line is checked again before you can approve it.';
        }
        return this.api.approve(draft.id, id, unit.revision);
      },
      `unit-${id}`,
    );
  }

  // by one from where the line stands when this is sent, which a change before it may have shifted
  protected move(by: -1 | 1): void {
    const { id } = this.unit();
    void this.store.act(
      `move:${id}`,
      'Line moved.',
      async (draft) => {
        const units = entriesOf(draft.document).find((entry) =>
          entry.units.some((one) => one.id === id),
        )?.units;
        const to = (units?.findIndex((one) => one.id === id) ?? 0) + by;
        return units && to >= 0 && to < units.length
          ? this.api.moveUnit(draft.id, id, draft.revision, to)
          : CHANGED;
      },
      `unit-${id}`,
    );
  }

  protected remove(): void {
    const { id } = this.unit();
    const entry = `entry-${this.entry().id}`;
    const saw = this.store.seen([this.unit()]);
    void this.store.act(
      `remove:${id}`,
      'Line removed.',
      async (draft) => {
        if (!saw(this.store.units().filter((one) => one.id === id))) {
          return CHANGED;
        }
        const next = await this.api.removeUnit(draft.id, id, draft.revision);
        this.store.drop(id);
        return next;
      },
      entry,
    );
  }

  protected accept({ id, unitId }: SuggestionResponse): void {
    const saw = this.store.seen([this.unit()]);
    void this.store.edit(
      `suggestion:${id}`,
      'The new text is in place.',
      async () => {
        const unit = this.store.units().find((one) => one.id === unitId);
        if (!unit) {
          return 'That line is gone.';
        }
        return saw([unit]) ? this.api.accept(id, unit.revision) : CHANGED;
      },
      `unit-${unitId}`,
    );
  }

  protected discard({ id, unitId }: SuggestionResponse): void {
    void this.store.act(
      `suggestion:${id}`,
      'Your text stays.',
      () => this.api.discard(id),
      `unit-${unitId}`,
    );
  }

  protected clear(
    { claim, at }: { claim: Claim; at: number },
    factRevisionId: string,
    metricId: string | null,
  ): void {
    // the line as the user saw it beside the claim
    const { id, revision } = this.unit();
    void this.store.act(
      `clear:${id}:${at}`,
      'The flag is cleared.',
      (draft) =>
        this.api.clearFlag(draft.id, id, {
          expectedRevision: revision,
          claim: at,
          claimText: claim.text,
          factRevisionId,
          metricId,
        }),
      `unit-${id}`,
    );
  }
}
