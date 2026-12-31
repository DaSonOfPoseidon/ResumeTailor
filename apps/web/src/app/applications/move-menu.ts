import { Component, computed, input, output } from '@angular/core';
import type { RequirementPlace } from '@resumetailor/shared';
import { RowMenu } from '../shared/row-menu';
import { PLACE_WORDS } from './requirement-view';

// The `⋯` menu of one group of requirements: the two places where it could be instead
@Component({
  selector: 'app-move-menu',
  imports: [RowMenu],
  template: `
    <app-row-menu [label]="'More actions for ' + name()">
      @for (to of others(); track to) {
        <button
          type="button"
          [attr.data-test]="'move-' + to"
          [disabled]="disabled()"
          (click)="moved.emit(to)"
        >
          Move to {{ words[to] }}
        </button>
      }
    </app-row-menu>
  `,
})
export class MoveMenu {
  readonly name = input.required<string>();
  readonly place = input.required<RequirementPlace>();
  readonly disabled = input(false);
  readonly moved = output<RequirementPlace>();

  protected readonly words = PLACE_WORDS;
  protected readonly others = computed(() =>
    (Object.keys(PLACE_WORDS) as RequirementPlace[]).filter((place) => place !== this.place()),
  );
}
