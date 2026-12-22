import { Component, input, linkedSignal, output, signal } from '@angular/core';
import type { FactPayload, Metric } from '@resumetailor/shared';

type Field = { key: string; label: string; long?: boolean; hint?: string };

const DATE_HINT = 'Year, or year and month: 2021 or 2021-03';
const FIELDS: Record<FactPayload['kind'], Field[]> = {
  employment: [
    { key: 'title', label: 'Title' },
    { key: 'employer', label: 'Employer' },
    { key: 'location', label: 'Location' },
  ],
  accomplishment: [{ key: 'text', label: 'What you did', long: true }],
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
};

// A metric while it is edited: its number as the user typed it
type MetricDraft = Omit<Metric, 'value'> & { value: string };

const orNull = (text: string) => (text.trim() === '' ? null : text.trim());

// Edits the content of one fact. It changes nothing itself: `save` gives the new payload.
@Component({
  selector: 'app-fact-editor',
  template: `
    <form (submit)="submit($event)">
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
          <textarea name="skills" rows="3" [value]="skills()"></textarea>
        </label>
        <fieldset>
          <legend>Numbers</legend>
          @for (metric of metrics(); track metric.id; let i = $index) {
            <div class="metric" data-test="metric">
              <label>
                Value
                <input
                  name="value"
                  inputmode="decimal"
                  [value]="metric.value"
                  (input)="patch(i, { value: value.value })"
                  #value
                />
              </label>
              <label>
                Unit
                <input
                  name="unit"
                  [value]="metric.unit ?? ''"
                  (input)="patch(i, { unit: unit.value })"
                  #unit
                />
              </label>
              <label>
                Change
                <select
                  name="direction"
                  (change)="patch(i, { direction: directionOf(direction.value) })"
                  #direction
                >
                  @for (option of directions; track option.value) {
                    <option [value]="option.value" [selected]="option.value === metric.direction">
                      {{ option.label }}
                    </option>
                  }
                </select>
              </label>
              <label class="wide">
                What was measured
                <input
                  name="subject"
                  [value]="metric.subject ?? ''"
                  (input)="patch(i, { subject: subject.value })"
                  #subject
                />
              </label>
              <label>
                Where it applies
                <input
                  name="scope"
                  [value]="metric.scope ?? ''"
                  (input)="patch(i, { scope: scope.value })"
                  #scope
                />
              </label>
              <label>
                Time span
                <input
                  name="period"
                  [value]="metric.period ?? ''"
                  (input)="patch(i, { period: span.value })"
                  #span
                />
              </label>
              <button type="button" (click)="remove(i)">Remove number</button>
            </div>
          }
          <button type="button" data-test="add-metric" (click)="add()">Add a number</button>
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
  protected readonly directions: { value: Metric['direction']; label: string }[] = [
    { value: 'absolute', label: 'none, a plain number' },
    { value: 'increase', label: 'increase' },
    { value: 'decrease', label: 'decrease' },
  ];
  protected readonly problem = signal<string | null>(null);
  protected readonly metrics = linkedSignal<MetricDraft[]>(() => {
    const payload = this.payload();
    return payload.kind === 'accomplishment'
      ? payload.metrics.map((metric) => ({ ...metric, value: String(metric.value) }))
      : [];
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
  protected skills(): string {
    const payload = this.payload();
    return payload.kind === 'accomplishment' ? payload.skills.join('\n') : '';
  }
  protected directionOf(value: string): Metric['direction'] {
    return this.directions.find((option) => option.value === value)?.value ?? 'absolute';
  }

  protected patch(index: number, change: Partial<MetricDraft>): void {
    this.metrics.update((all) => all.map((m, i) => (i === index ? { ...m, ...change } : m)));
  }
  protected remove(index: number): void {
    this.metrics.update((all) => all.filter((_, i) => i !== index));
  }
  protected add(): void {
    this.metrics.update((all) => [
      ...all,
      {
        id: crypto.randomUUID(),
        value: '',
        unit: '',
        direction: 'absolute',
        subject: '',
        period: null,
        scope: null,
      },
    ]);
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
      const metrics = this.metrics().map((metric) => ({
        ...metric,
        value: metric.value.trim() === '' ? NaN : Number(metric.value),
        unit: orNull(metric.unit ?? ''),
        subject: orNull(metric.subject ?? ''),
        scope: orNull(metric.scope ?? ''),
        period: orNull(metric.period ?? ''),
      }));
      if (metrics.some(({ value }) => !Number.isFinite(value))) {
        this.problem.set('Enter each value as a number, such as 1200 or 2.5, or remove it.');
        return;
      }
      changed['metrics'] = metrics;
      changed['skills'] = String(data.get('skills') ?? '')
        .split('\n')
        .map((skill) => skill.trim())
        .filter((skill) => skill !== '');
    }
    this.problem.set(null);
    // the API checks the content, and its message is shown
    this.save.emit(changed as FactPayload);
  }
}
