import { Component, computed, input } from '@angular/core';
import { type FactPayload, graduationOf, type Period } from '@resumetailor/shared';
import { type FactField, factFields } from './fact-text';

// the fields that can hold several values, each of which is added or removed by itself
const LISTS = new Set(['Results', 'Skills']);

// what `these` holds beyond `those`, a value as often as it holds it more
function beyond(these: string[], those: string[]): string[] {
  const left = [...those];
  return these.filter((value) => {
    const at = left.indexOf(value);
    if (at === -1) {
      return true;
    }
    left.splice(at, 1);
    return false;
  });
}

type School = Extract<FactPayload, { kind: 'education' }>;
type Certificate = Extract<FactPayload, { kind: 'certification' }>;

// the dates of a fact that has a period: the one date of a school is its graduation, at whichever end it stands
function periodOf(payload: FactPayload): Period | null {
  if (!('period' in payload)) {
    return null;
  }
  const graduation = payload.kind === 'education' ? graduationOf(payload.period) : null;
  return graduation === null ? payload.period : { start: null, end: graduation };
}

// a date is held by the same one, and by one that gives it more exactly
const holds = (held: string | null | undefined, own: string | null | undefined) =>
  own == null || (held?.startsWith(own) ?? false);

const normal = (text: string) => text.trim().toLowerCase();
const partsOf = (text: string) =>
  text
    .split(',')
    .map(normal)
    .filter((part) => part !== '');
// the parts of a school's subject, which a resume writes by itself or after a comma of the degree
const subjectsOf = ({ credential, field }: School) =>
  partsOf([...(credential ?? '').split(',').slice(1), field ?? ''].join(','));

// whether the result holds what the double states in a field, though it doesn't write it the same way
function heldOtherwise(result: FactPayload, double: FactPayload, name: string): boolean {
  switch (name) {
    case 'Dates': {
      const [held, own] = [periodOf(result), periodOf(double)];
      return holds(held?.start, own?.start) && holds(held?.end, own?.end);
    }
    case 'Issued':
      return holds((result as Certificate).issued, (double as Certificate).issued);
    case 'Expires':
      return holds((result as Certificate).expires, (double as Certificate).expires);
    case 'Subject': {
      const held = subjectsOf(result as School);
      return partsOf((double as School).field!).every((part) => held.includes(part));
    }
    case 'Degree or course': {
      const [degree = '', ...rest] = (double as School).credential!.split(',');
      const held = subjectsOf(result as School);
      return (
        normal(degree) === normal((result as School).credential?.split(',')[0] ?? '') &&
        partsOf(rest.join(',')).every((part) => held.includes(part))
      );
    }
    default:
      return false;
  }
}

// What a double states that the result of a merge doesn't hold, field by field
export function notCarried(result: FactPayload, double: FactPayload): FactField[] {
  const held = factFields(result);
  return factFields(double).flatMap(({ name, values }, at) => {
    const gone = beyond(values, held[at]!.values);
    return gone.length === 0 || heldOtherwise(result, double, name) ? [] : [{ name, values: gone }];
  });
}

type Value = { mark: 'Added' | 'Removed' | null; text: string };
type Row = {
  name: string;
  before: Value[];
  after: Value[];
  change: 'Added' | 'Removed' | 'Changed' | null;
};

const plain = (values: string[]): Value[] => values.map((text) => ({ mark: null, text }));

// Every field that one of the two states, with what happens to it
function rowsOf(before: FactPayload, after: FactPayload): Row[] {
  const now = factFields(before);
  return factFields(after).flatMap(({ name, values }, at): Row[] => {
    const was = now[at]!.values;
    if (was.length === 0 && values.length === 0) {
      return [];
    }
    const added = beyond(values, was);
    const gone = beyond(was, values);
    const change =
      added.length === 0 && gone.length === 0
        ? null
        : was.length === 0
          ? 'Added'
          : values.length === 0
            ? 'Removed'
            : 'Changed';
    let shown = plain(values);
    if (LISTS.has(name)) {
      // of equal values, the first ones are those that were there
      const kept = [...was];
      shown = values.map((text) => {
        const found = kept.indexOf(text);
        if (found === -1) {
          return { mark: 'Added', text };
        }
        kept.splice(found, 1);
        return { mark: null, text };
      });
      shown.push(...gone.map((text): Value => ({ mark: 'Removed', text })));
    }
    return [{ name, before: plain(was), after: shown, change }];
  });
}

// What a fact says now and what it will say, field by field. What changes is said in words, and comes first.
@Component({
  selector: 'app-fact-changes',
  // the roles keep it a table for a screen reader where its rows are stacked
  template: `
    @if (changed().length === 0) {
      <p data-test="no-change">Nothing that it states changes.</p>
    }
    <table role="table">
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">Field</th>
          <th role="columnheader" scope="col">{{ beforeLabel() }}</th>
          <th role="columnheader" scope="col">{{ afterLabel() }}</th>
        </tr>
      </thead>
      @if (changed().length > 0) {
        <tbody role="rowgroup" class="changed">
          @for (row of changed(); track row.name) {
            <tr role="row" data-test="field">
              <th role="rowheader" scope="row">
                {{ row.name }}
                <span class="change">{{ row.change }}</span>
              </th>
              <td role="cell">
                <span class="label">{{ beforeLabel() }}</span>
                @for (value of row.before; track $index) {
                  <span class="value">{{ value.text }}</span>
                } @empty {
                  <span class="value none">Not stated</span>
                }
              </td>
              <td role="cell">
                <span class="label">{{ afterLabel() }}</span>
                @for (value of row.after; track $index) {
                  <span class="value" [class.gone]="value.mark === 'Removed'">
                    @if (value.mark) {
                      <strong>{{ value.mark }}:</strong>
                    }
                    {{ value.text }}
                  </span>
                } @empty {
                  <span class="value none">Not stated</span>
                }
              </td>
            </tr>
          }
        </tbody>
      }
      @if (same().length > 0) {
        <tbody role="rowgroup" class="same">
          <tr role="row">
            <th role="columnheader" scope="rowgroup" colspan="3">Stays the same</th>
          </tr>
          @for (row of same(); track row.name) {
            <tr role="row" data-test="field">
              <th role="rowheader" scope="row">{{ row.name }}</th>
              <td role="cell" colspan="2">
                @for (value of row.after; track $index) {
                  <span class="value">{{ value.text }}</span>
                }
              </td>
            </tr>
          }
        </tbody>
      }
    </table>
  `,
  styles: `
    :host {
      display: block;
      container-type: inline-size;
      margin: var(--space-2) 0;
    }
    p {
      margin: 0 0 var(--space-2);
    }
    table {
      display: table;
      width: 100%;
      table-layout: fixed;
      border-collapse: separate;
      border-spacing: 0;
      border-radius: 6px;
      background: var(--raised);
      font-size: var(--step--1);
      overflow-wrap: anywhere;
    }
    th,
    td {
      padding: var(--space-1) var(--space-3) var(--space-1) 0;
    }
    th:first-child,
    td:first-child {
      padding-left: var(--space-3);
    }
    tbody:last-child tr:last-child > * {
      border-bottom: 0;
    }
    thead th:first-child {
      width: 24%;
    }
    .value,
    .change {
      display: block;
    }
    .change {
      color: var(--waiting);
      font-weight: 600;
    }
    strong {
      color: var(--in-use);
    }
    .gone strong {
      color: var(--problem);
    }
    .label {
      display: none;
    }
    .none,
    .gone,
    .same th,
    .same td {
      color: var(--quiet);
    }
    .same th {
      font-weight: 400;
    }
    .same th[scope='rowgroup'] {
      font-weight: 650;
    }
    // too narrow for three columns: each row stands by itself, and each value says which side it is
    @container (max-width: 30rem) {
      table,
      tbody,
      tr,
      th,
      td {
        display: block;
      }
      thead {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      tr {
        padding: var(--space-1) var(--space-2);
        border-bottom: 1px solid var(--line);
      }
      tbody:last-child tr:last-child {
        border-bottom: 0;
      }
      th,
      td,
      th:first-child,
      td:first-child {
        padding-right: 0;
        padding-left: 0;
        border: 0;
      }
      .label {
        display: block;
        color: var(--quiet);
        font-weight: 650;
      }
    }
  `,
})
export class FactChanges {
  readonly before = input.required<FactPayload>();
  readonly after = input.required<FactPayload>();
  readonly beforeLabel = input.required<string>();
  readonly afterLabel = input.required<string>();

  private readonly rows = computed(() => rowsOf(this.before(), this.after()));
  protected readonly changed = computed(() => this.rows().filter(({ change }) => change !== null));
  protected readonly same = computed(() => this.rows().filter(({ change }) => change === null));
}
