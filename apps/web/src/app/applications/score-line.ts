import { Component, computed, input } from '@angular/core';
import type { Score } from '@resumetailor/shared';
import { scoreParts } from './score-text';

// A score in words. A fit that rests on too little is greyed, and says so.
@Component({
  selector: 'app-score-line',
  template: `
    @for (part of parts(); track $index) {
      {{ $first ? '' : ' · ' }}<span [class.low]="part.low">{{ part.text }}</span>
      @if (part.low) {
        <span class="badge" data-test="low">low confidence</span>
      }
    }
  `,
  styles: `
    .low {
      color: var(--quiet);
    }
    .badge {
      padding: 0 var(--space-2);
      margin-left: var(--space-1);
      border: 1px dashed var(--waiting);
      border-radius: 6px;
      color: var(--waiting);
      font-size: var(--step--1);
      font-weight: 600;
      white-space: nowrap;
    }
  `,
})
export class ScoreLine {
  readonly score = input.required<Score | null>();
  protected readonly parts = computed(() => scoreParts(this.score()));
}
