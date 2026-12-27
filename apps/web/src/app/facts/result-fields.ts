import { Component, input, output } from '@angular/core';
import { type Metric, wordingsOf } from '@resumetailor/shared';
import { type ResultKey, type ResultValues, RESULT_FIELDS, validOf } from './result-values';

const TYPES: { value: Metric['type']; label: string }[] = [
  { value: 'change', label: 'Changed by an amount' },
  { value: 'from_to', label: 'Went from one value to another' },
  { value: 'count', label: 'A count of something' },
];
// nothing is chosen for a new result, so a change is never turned around unnoticed
const DIRECTIONS = [
  { value: '', label: 'Choose one' },
  { value: 'increase', label: 'went up' },
  { value: 'decrease', label: 'went down' },
];

// The fields of one result, with the words that a resume can say it in. What goes into it stands below them.
@Component({
  selector: 'app-result-fields',
  template: `
    <label class="wide">
      Kind of result
      <select name="type" (change)="set({ type: typeOf(kind.value) })" #kind>
        @for (option of types; track option.value) {
          <option [value]="option.value" [selected]="option.value === result().type">
            {{ option.label }}
          </option>
        }
      </select>
    </label>
    @for (field of fields[result().type]; track field.key) {
      <label [class.wide]="field.wide">
        @if (field.key === 'atLeast') {
          <input
            type="checkbox"
            name="atLeast"
            [checked]="result().atLeast === 'true'"
            (change)="type('atLeast', '' + more.checked)"
            #more
          />
        }
        {{ field.label }}
        @if (field.key === 'direction') {
          <select name="direction" (change)="type('direction', direction.value)" #direction>
            @for (option of directions; track option.value) {
              <option [value]="option.value" [selected]="option.value === result().direction">
                {{ option.label }}
              </option>
            }
          </select>
        } @else if (field.key !== 'atLeast') {
          <input
            [name]="field.key"
            [placeholder]="field.example ? 'such as ' + field.example : ''"
            [value]="result()[field.key]"
            (input)="type(field.key, box.value)"
            #box
          />
        }
      </label>
    }
    @if (worded()) {
      @let written = wordings();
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
    <ng-content />
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
      gap: 0 var(--space-3);
      align-items: end;
      padding-bottom: var(--space-3);
      margin-bottom: var(--space-3);
      border-bottom: 1px solid var(--line);
    }
    .wide {
      grid-column: 1 / -1;
    }
    ul {
      margin: 0 0 var(--space-3);
      padding-left: var(--space-3);
      overflow-wrap: anywhere;
    }
  `,
})
export class ResultFields {
  readonly result = input.required<ResultValues>();
  // a line that is only quoted is never worded anew
  readonly worded = input(true);
  readonly changed = output<Partial<ResultValues>>();

  protected readonly fields = RESULT_FIELDS;
  protected readonly types = TYPES;
  protected readonly directions = DIRECTIONS;

  protected wordings(): string[] {
    return validOf([this.result()]).flatMap(wordingsOf);
  }
  protected typeOf(value: string): Metric['type'] {
    return TYPES.find((option) => option.value === value)?.value ?? 'change';
  }
  protected type(key: ResultKey, value: string): void {
    this.set({ [key]: value });
  }
  protected set(change: Partial<ResultValues>): void {
    this.changed.emit(change);
  }
}
