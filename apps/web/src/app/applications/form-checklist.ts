import { Component, input, output } from '@angular/core';
import type { RequirementPlace } from '@resumetailor/shared';
import { MoveMenu } from './move-menu';
import { RecordEvidence } from './record-evidence';
import type { GroupView } from './requirement-view';

// What an application form asks: the user's yes or no for this application, beside the words of the posting.
// An answer of another application is only said here, and counts once its button is clicked.
@Component({
  selector: 'app-form-checklist',
  imports: [MoveMenu, RecordEvidence],
  template: `
    @for (group of groups(); track group.id) {
      <div
        class="group"
        [class.choice]="group.choice"
        [attr.data-group]="group.id"
        role="group"
        [attr.aria-label]="group.name"
        tabindex="-1"
      >
        @if (group.choice) {
          <h3 class="under">One of these</h3>
        }
        <app-move-menu
          [name]="group.name"
          [place]="group.place"
          [disabled]="busy()"
          (moved)="moved.emit({ group, place: $event })"
        />
        <ul>
          @for (item of group.items; track item.id) {
            <li
              class="check"
              [class]="item.state"
              [class.settled]="item.settled"
              data-test="form-item"
            >
              <span class="mark">{{ item.word }}</span>
              <div>
                <p>
                  <span class="term" [class.highlight]="item.waiting">{{ item.term }}</span>&ngsp;
                  <span class="note">{{ item.asked }}</span>
                </p>
                @for (quote of item.quotes; track $index) {
                  <div class="source">
                    Posting:
                    <blockquote>{{ quote }}</blockquote>
                  </div>
                }
                @if (item.answer === null && item.suggested !== null) {
                  <p class="suggested">
                    You said {{ item.suggested ? 'Yes' : 'No' }} for another application. Check the
                    posting's words, then confirm.
                  </p>
                }
                @if (item.changed) {
                  <p class="reason">
                    A fact that showed this has changed since the analysis. Analyze again to compare
                    the new wording.
                  </p>
                } @else if (item.answer === null && item.settled && item.reason) {
                  <p class="reason">{{ item.reason }}</p>
                }
                @if (item.answer === null) {
                  <app-record-evidence [evidence]="item.evidence" />
                }
                @if (item.needed) {
                  <p class="needed">
                    The posting says it is needed, so this application counts as not eligible.
                  </p>
                }
                @if (item.quotes.length > 0) {
                  <!-- not turned off while a request is out: the button would lose the focus -->
                  <div class="actions" role="group" [attr.aria-label]="item.term">
                    @for (choice of choices; track choice.test) {
                      <button
                        type="button"
                        [attr.data-test]="choice.test"
                        [attr.aria-pressed]="item.answer === choice.answer"
                        [attr.aria-disabled]="busy()"
                        (click)="answered.emit({ itemId: item.id, answer: choice.answer })"
                      >
                        {{ choice.label }}
                      </button>
                    }
                  </div>
                }
              </div>
            </li>
          }
        </ul>
      </div>
    }
  `,
  styleUrl: './form-checklist.scss',
})
export class FormChecklist {
  readonly groups = input.required<GroupView[]>();
  // an action of the page is under way, and another one waits for it
  readonly busy = input.required<boolean>();
  readonly answered = output<{ itemId: string; answer: boolean }>();
  readonly moved = output<{ group: GroupView; place: RequirementPlace }>();

  protected readonly choices = [
    { answer: true, test: 'form-yes', label: 'Yes' },
    { answer: false, test: 'form-no', label: 'No' },
  ];
}
