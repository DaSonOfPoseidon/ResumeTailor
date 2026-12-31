import { Component, input } from '@angular/core';
import type { Evidence } from './requirement-view';

// What of the record shows a requirement
@Component({
  selector: 'app-record-evidence',
  template: `
    @for (shown of evidence(); track shown.id) {
      <div class="evidence">
        @if (shown.text; as text) {
          <p>From your record: {{ text.main }}</p>
          @for (detail of text.details; track $index) {
            <p>{{ detail }}</p>
          }
          @if (shown.retired) {
            <p>You have stopped using this fact.</p>
          }
        } @else {
          <p>This fact has changed since the score was calculated.</p>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .evidence {
      margin-top: var(--space-1);
      color: var(--quiet);
      font-size: var(--step--1);
    }
    p {
      margin: 0;
    }
  `,
})
export class RecordEvidence {
  readonly evidence = input.required<Evidence[]>();
}
