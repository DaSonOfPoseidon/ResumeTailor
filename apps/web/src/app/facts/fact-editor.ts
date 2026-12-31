import { Component, computed, input, linkedSignal, output, signal } from '@angular/core';
import { type FactPayload, uncoveredNumbers } from '@resumetailor/shared';
import { uncoveredNote } from './fact-text';
import { ResultFields } from './result-fields';
import {
  blankResult,
  orNull,
  problemOf,
  type ResultValues,
  validOf,
  valuesOf,
} from './result-values';

type Field = { key: string; label: string; long?: boolean; hint?: string };

export const DATE_HINT = 'Year, or year and month: 2021 or 2021-03';
export const FIELDS: Record<FactPayload['kind'], Field[]> = {
  employment: [
    { key: 'title', label: 'Title' },
    { key: 'employer', label: 'Employer' },
    { key: 'location', label: 'Location' },
  ],
  // has a block of its own below
  accomplishment: [],
  skill_claim: [
    { key: 'skill', label: 'Skill' },
    { key: 'detail', label: 'Detail', long: true },
  ],
  education: [
    { key: 'credential', label: 'Degree or course' },
    { key: 'institution', label: 'School' },
    { key: 'field', label: 'Subject' },
  ],
  certification: [
    { key: 'name', label: 'Certification' },
    { key: 'issuer', label: 'Issued by' },
    { key: 'issued', label: 'Issued', hint: DATE_HINT },
    { key: 'expires', label: 'Expires', hint: DATE_HINT },
  ],
  eligibility: [{ key: 'statement', label: 'Statement', long: true }],
  project: [
    { key: 'name', label: 'Project name' },
    { key: 'url', label: 'Link', hint: 'A web address that starts with https:// or http://' },
  ],
};

// The parts of an accomplishment's line, and how each is asked for
export const PARTS = [
  { key: 'action', label: 'What you did (verb)', example: 'reduced' },
  { key: 'object', label: 'What it was', example: 'page load time' },
  { key: 'method', label: 'How', example: 'by adding a cache' },
  { key: 'context', label: 'For whom or where', example: 'the checkout team' },
] as const;

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

// Edits the content of one fact. It changes nothing itself: `save` gives the new payload.
@Component({
  selector: 'app-fact-editor',
  imports: [ResultFields],
  template: `
    <form (submit)="submit($event)">
      @if (payload().kind === 'accomplishment') {
        <label>
          Original line
          <textarea
            name="text"
            rows="3"
            [value]="parts().text"
            (input)="setPart('text', line.value)"
            #line
          ></textarea>
        </label>
        <label class="check">
          <input
            type="checkbox"
            name="quoteOnly"
            [checked]="parts().quoteOnly"
            (change)="setQuoteOnly(quoted.checked)"
            #quoted
          />
          Quote only
          <span class="note">
            A resume uses this line exactly as it is written, or leaves it out. It needs no parts.
          </span>
        </label>
        @if (!parts().quoteOnly) {
          <div class="fields">
            @for (part of partFields; track part.key) {
              <label>
                {{ part.label }}
                <input
                  [name]="part.key"
                  [placeholder]="'such as ' + part.example"
                  [value]="parts()[part.key]"
                  (input)="setPart(part.key, box.value)"
                  #box
                />
              </label>
            }
          </div>
        }
      }
      <div class="fields own">
        @for (field of fields(); track field.key) {
          <label [class.wide]="field.long">
            {{ field.label }}
            @if (field.long) {
              <textarea [name]="field.key" rows="3" [value]="valueOf(field.key)"></textarea>
            } @else {
              <input [name]="field.key" [value]="valueOf(field.key)" />
            }
            @if (field.hint) {
              <span class="note">{{ field.hint }}</span>
            }
          </label>
        }
      </div>
      @if (hasPeriod()) {
        <div class="pair">
          <label>From <input name="start" [value]="period().start ?? ''" /></label>
          <label>To <input name="end" [value]="period().end ?? ''" /></label>
        </div>
        <p class="note">{{ dateHint }}. Write "present" for what still goes on.</p>
      }
      @if (payload().kind === 'accomplishment') {
        <label>
          Skills, each on its own line
          <textarea
            name="skills"
            rows="3"
            [value]="parts().skills"
            (input)="setPart('skills', skills.value)"
            #skills
          ></textarea>
        </label>
        <fieldset>
          <legend>Results</legend>
          @for (result of results(); track result.id; let i = $index) {
            <app-result-fields
              data-test="metric"
              [result]="result"
              [worded]="!parts().quoteOnly"
              (changed)="patch(i, $event)"
            >
              <button type="button" data-test="remove-metric" (click)="remove(i)">
                Remove result
              </button>
            </app-result-fields>
          }
          @for (number of uncovered(); track number) {
            <p class="note" data-test="uncovered">{{ uncoveredNote(number) }}</p>
          }
          <button type="button" data-test="add-metric" (click)="add()">Add a result</button>
        </fieldset>
      }
      @if (problem() ?? error(); as message) {
        <p role="alert" class="error">{{ message }}</p>
      }
      <div class="actions">
        <button type="submit" class="primary" [disabled]="busy() || blocked()">
          {{ saveLabel() }}
        </button>
        <button type="button" data-test="discard" [disabled]="busy()" (click)="cancelled.emit()">
          {{ discardLabel() }}
        </button>
      </div>
    </form>
  `,
  styles: `
    form {
      padding: var(--space-3);
      border-radius: 6px;
      background: var(--raised);
    }
    .pair {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
      gap: 0 var(--space-3);
      align-items: end;
    }
    .check .note {
      display: block;
    }
    // a hint under one field leaves the field beside it where it is
    .own {
      align-items: start;
    }
  `,
})
export class FactEditor {
  readonly payload = input.required<FactPayload>();
  readonly busy = input(false);
  // the form can't be saved, and can still be read and discarded
  readonly blocked = input(false);
  readonly saveLabel = input('Save change');
  readonly discardLabel = input('Discard change');
  // results that another form started, which follow those of the payload, filled in as far as they are
  readonly extraResults = input<readonly ResultValues[]>([]);
  // what the server said about the last save
  readonly error = input<string | null>(null);
  readonly save = output<FactPayload>();
  readonly cancelled = output<void>();

  protected readonly dateHint = DATE_HINT;
  protected readonly partFields = PARTS;
  protected readonly uncoveredNote = uncoveredNote;
  protected readonly problem = signal<string | null>(null);
  // an accomplishment's fields, which also keep what a hidden one holds
  protected readonly parts = linkedSignal(() => {
    const payload = this.payload();
    const known = payload.kind === 'accomplishment' ? payload : null;
    return {
      quoteOnly: known?.use === 'quote_only',
      text: known?.text ?? '',
      action: known?.action ?? '',
      object: known?.object ?? '',
      method: known?.method ?? '',
      context: known?.context ?? '',
      skills: known?.skills.join('\n') ?? '',
    };
  });
  protected readonly results = linkedSignal<ResultValues[]>(() => {
    const payload = this.payload();
    return payload.kind === 'accomplishment'
      ? [...payload.metrics.map(valuesOf), ...this.extraResults()]
      : [];
  });
  protected readonly uncovered = computed(() => {
    const { quoteOnly, text, skills } = this.parts();
    return quoteOnly
      ? []
      : uncoveredNumbers({ text, skills: linesOf(skills), metrics: validOf(this.results()) });
  });

  protected fields = () => FIELDS[this.payload().kind];
  protected valueOf(key: string): string {
    return String((this.payload() as unknown as Record<string, unknown>)[key] ?? '');
  }
  protected hasPeriod = () => 'period' in this.payload();
  protected period() {
    const payload = this.payload();
    return ('period' in payload ? payload.period : null) ?? { start: null, end: null };
  }
  protected setPart(key: 'text' | 'skills' | (typeof PARTS)[number]['key'], value: string): void {
    this.parts.update((parts) => ({ ...parts, [key]: value }));
  }
  protected setQuoteOnly(quoteOnly: boolean): void {
    this.parts.update((parts) => ({ ...parts, quoteOnly }));
  }

  protected patch(index: number, change: Partial<ResultValues>): void {
    this.results.update((all) => all.map((m, i) => (i === index ? { ...m, ...change } : m)));
  }
  protected remove(index: number): void {
    this.results.update((all) => all.filter((_, i) => i !== index));
  }
  protected add(): void {
    this.results.update((all) => [...all, blankResult()]);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.busy() || this.blocked()) {
      return;
    }
    const before = this.payload();
    const data = new FormData(event.target as HTMLFormElement);
    const text = (name: string) => orNull(String(data.get(name) ?? ''));
    const changed: Record<string, unknown> = { ...before };
    for (const { key } of this.fields()) {
      changed[key] = text(key);
    }
    if (this.hasPeriod()) {
      const period = { start: text('start'), end: text('end')?.toLowerCase() ?? null };
      const none = period.start === null && period.end === null;
      changed['period'] = before.kind === 'accomplishment' && none ? null : period;
    }
    if (before.kind === 'accomplishment') {
      for (const [i, result] of this.results().entries()) {
        const problem = problemOf(result);
        if (problem) {
          const { label, why } = problem;
          this.problem.set(`Result ${i + 1}, “${label}”: ${why}. Fix it, or remove the result.`);
          return;
        }
      }
      const parts = this.parts();
      changed['use'] = parts.quoteOnly ? 'quote_only' : 'free';
      changed['text'] = orNull(parts.text);
      for (const { key } of PARTS) {
        changed[key] = orNull(parts[key]);
      }
      changed['skills'] = linesOf(parts.skills);
      changed['metrics'] = validOf(this.results());
    }
    this.problem.set(null);
    // the API checks the content, and its message is shown
    this.save.emit(changed as FactPayload);
  }
}
