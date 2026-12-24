import { Component, computed, input, linkedSignal, output, signal } from '@angular/core';
import { type FactPayload, Metric, uncoveredNumbers, wordingsOf } from '@resumetailor/shared';
import { uncoveredNote } from './fact-text';

type Field = { key: string; label: string; long?: boolean; hint?: string };

const DATE_HINT = 'Year, or year and month: 2021 or 2021-03';
const FIELDS: Record<FactPayload['kind'], Field[]> = {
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
const PARTS = [
  { key: 'action', label: 'What you did (verb)', example: 'reduced' },
  { key: 'object', label: 'What it was', example: 'page load time' },
  { key: 'method', label: 'How', example: 'by adding a cache' },
  { key: 'context', label: 'For whom or where', example: 'the checkout team' },
] as const;

type ResultKey =
  | 'direction'
  | 'subject'
  | 'by'
  | 'from'
  | 'to'
  | 'unit'
  | 'lead'
  | 'value'
  | 'atLeast'
  | 'what'
  | 'period';
// A result while it is edited: every field of every kind, as the user typed it. The id stays, and so does
// what was typed for another kind.
type ResultDraft = Record<ResultKey, string> & { id: string; type: Metric['type'] };

type ResultField = { key: ResultKey; label: string; example?: string; wide?: boolean };

const SUBJECT: ResultField = { key: 'subject', label: 'What was measured', wide: true };
const UNIT: ResultField = { key: 'unit', label: 'Unit', example: '%, USD or ms' };
const SPAN: ResultField = { key: 'period', label: 'Time span', example: 'in 6 months' };
const RESULT_FIELDS: Record<Metric['type'], ResultField[]> = {
  change: [
    { key: 'direction', label: 'Direction' },
    SUBJECT,
    { key: 'by', label: 'By' },
    UNIT,
    SPAN,
  ],
  from_to: [SUBJECT, { key: 'from', label: 'From' }, { key: 'to', label: 'To' }, UNIT, SPAN],
  count: [
    { key: 'lead', label: 'Words before the number', example: 'serving' },
    { key: 'value', label: 'Number' },
    { key: 'atLeast', label: 'or more' },
    UNIT,
    { key: 'what', label: 'What was counted', example: 'users', wide: true },
    SPAN,
  ],
};

const EMPTY: Record<ResultKey, string> = {
  direction: '',
  subject: '',
  by: '',
  from: '',
  to: '',
  unit: '',
  lead: '',
  value: '',
  atLeast: '',
  what: '',
  period: '',
};

const orNull = (text: string) => (text.trim() === '' ? null : text.trim());
const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const draftOf = (metric: Metric): ResultDraft => {
  const typed = Object.entries(metric).map(([key, value]) => [key, String(value ?? '')]);
  return { ...EMPTY, ...Object.fromEntries(typed) } as ResultDraft;
};

// Number('') is 0, so a blank field is checked for first
const numberOf = (text: string) => (text.trim() === '' ? NaN : Number(text));

// The result as it would be saved, or why it can't be
const check = (draft: ResultDraft) =>
  Metric.safeParse({
    ...draft,
    by: numberOf(draft.by),
    from: numberOf(draft.from),
    to: numberOf(draft.to),
    value: numberOf(draft.value),
    atLeast: draft.atLeast === 'true',
    unit: orNull(draft.unit),
    period: orNull(draft.period),
  });

const validOf = (drafts: ResultDraft[]) =>
  drafts.flatMap((draft) => {
    const { success, data } = check(draft);
    return success ? [data] : [];
  });

// The first thing that is wrong with a result, in the words of its form
function problemOf(draft: ResultDraft, number: number): string | null {
  const [issue] = check(draft).error?.issues ?? [];
  if (issue === undefined) {
    return null;
  }
  const key = String(issue.path[0]);
  const label = RESULT_FIELDS[draft.type].find((field) => field.key === key)?.label ?? key;
  const why =
    key === 'direction'
      ? 'choose “went up” or “went down”'
      : issue.code === 'invalid_type'
        ? 'enter a number, such as 1200 or 2.5'
        : issue.message;
  return `Result ${number}, “${label}”: ${why}. Fix it, or remove the result.`;
}

// Edits the content of one fact. It changes nothing itself: `save` gives the new payload.
@Component({
  selector: 'app-fact-editor',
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
        }
      }
      @for (field of fields(); track field.key) {
        <label>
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
            <div class="metric" data-test="metric">
              <label class="wide">
                Kind of result
                <select name="type" (change)="patch(i, { type: typeOf(kind.value) })" #kind>
                  @for (option of types; track option.value) {
                    <option [value]="option.value" [selected]="option.value === result.type">
                      {{ option.label }}
                    </option>
                  }
                </select>
              </label>
              @for (field of resultFields[result.type]; track field.key) {
                <label [class.wide]="field.wide">
                  @if (field.key === 'atLeast') {
                    <input
                      type="checkbox"
                      name="atLeast"
                      [checked]="result.atLeast === 'true'"
                      (change)="type(i, 'atLeast', '' + more.checked)"
                      #more
                    />
                  }
                  {{ field.label }}
                  @if (field.key === 'direction') {
                    <select
                      name="direction"
                      (change)="patch(i, { direction: direction.value })"
                      #direction
                    >
                      @for (option of directions; track option.value) {
                        <option
                          [value]="option.value"
                          [selected]="option.value === result.direction"
                        >
                          {{ option.label }}
                        </option>
                      }
                    </select>
                  } @else if (field.key !== 'atLeast') {
                    <input
                      [name]="field.key"
                      [placeholder]="field.example ? 'such as ' + field.example : ''"
                      [value]="result[field.key]"
                      (input)="type(i, field.key, box.value)"
                      #box
                    />
                  }
                </label>
              }
              @if (!parts().quoteOnly) {
                @let written = wordings(result);
                @if (written.length > 0) {
                  <div class="wide">
                    <p class="note">A resume can say it in these words:</p>
                    <ul>
                      @for (wording of written; track wording) {
                        <li data-test="wording">{{ wording }}</li>
                      }
                    </ul>
                  </div>
                }
              }
              <button type="button" data-test="remove-metric" (click)="remove(i)">
                Remove result
              </button>
            </div>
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
        <button type="submit" class="primary" [disabled]="busy()">{{ saveLabel() }}</button>
        <button type="button" data-test="discard" [disabled]="busy()" (click)="cancelled.emit()">
          {{ discardLabel() }}
        </button>
      </div>
    </form>
  `,
  styles: `
    form {
      padding: var(--space-3);
      background: var(--paper);
    }
    .pair,
    .metric {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
      gap: 0 var(--space-3);
      align-items: end;
    }
    .metric {
      padding-bottom: var(--space-3);
      margin-bottom: var(--space-3);
      border-bottom: 1px solid var(--line);
    }
    .wide {
      grid-column: 1 / -1;
    }
    .check .note {
      display: block;
    }
    ul {
      margin: 0 0 var(--space-3);
      padding-left: var(--space-3);
      overflow-wrap: anywhere;
    }
  `,
})
export class FactEditor {
  readonly payload = input.required<FactPayload>();
  readonly busy = input(false);
  readonly saveLabel = input('Save change');
  readonly discardLabel = input('Discard change');
  // what the server said about the last save
  readonly error = input<string | null>(null);
  readonly save = output<FactPayload>();
  readonly cancelled = output<void>();

  protected readonly dateHint = DATE_HINT;
  protected readonly partFields = PARTS;
  protected readonly uncoveredNote = uncoveredNote;
  protected readonly resultFields = RESULT_FIELDS;
  protected readonly types: { value: Metric['type']; label: string }[] = [
    { value: 'change', label: 'Changed by an amount' },
    { value: 'from_to', label: 'Went from one value to another' },
    { value: 'count', label: 'A count of something' },
  ];
  // nothing is chosen for a new result, so a change is never turned around unnoticed
  protected readonly directions = [
    { value: '', label: 'Choose one' },
    { value: 'increase', label: 'went up' },
    { value: 'decrease', label: 'went down' },
  ];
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
  protected readonly results = linkedSignal<ResultDraft[]>(() => {
    const payload = this.payload();
    return payload.kind === 'accomplishment' ? payload.metrics.map(draftOf) : [];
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

  protected wordings(draft: ResultDraft): string[] {
    return validOf([draft]).flatMap(wordingsOf);
  }
  protected typeOf(value: string): Metric['type'] {
    return this.types.find((option) => option.value === value)?.value ?? 'change';
  }
  protected type(index: number, key: ResultKey, value: string): void {
    this.patch(index, { [key]: value });
  }
  protected patch(index: number, change: Partial<ResultDraft>): void {
    this.results.update((all) => all.map((m, i) => (i === index ? { ...m, ...change } : m)));
  }
  protected remove(index: number): void {
    this.results.update((all) => all.filter((_, i) => i !== index));
  }
  protected add(): void {
    this.results.update((all) => [...all, { ...EMPTY, id: crypto.randomUUID(), type: 'change' }]);
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.busy()) {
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
      const problem = this.results()
        .map((draft, i) => problemOf(draft, i + 1))
        .find((found) => found !== null);
      if (problem) {
        this.problem.set(problem);
        return;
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
