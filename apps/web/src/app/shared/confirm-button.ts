import { Component, input, output, signal } from '@angular/core';

// A button for what can't be undone: the first click asks, the second one does it
@Component({
  selector: 'app-confirm-button',
  template: `
    @if (asking()) {
      <span role="alert">{{ question() }} This cannot be undone.</span>
      <button
        type="button"
        class="primary"
        data-test="confirm"
        [disabled]="disabled()"
        (click)="confirm()"
      >
        {{ label() }}
      </button>
      <button type="button" data-test="keep" (click)="asking.set(false)">
        {{ keepLabel() }}
      </button>
    } @else {
      <button
        type="button"
        data-test="retire"
        [attr.aria-describedby]="describedBy()"
        [disabled]="disabled()"
        (click)="asking.set(true)"
      >
        {{ label() }}
      </button>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      align-items: center;
    }
  `,
})
export class ConfirmButton {
  readonly label = input.required<string>();
  readonly question = input.required<string>();
  // what the other button says, which leaves things as they are
  readonly keepLabel = input('Keep it');
  readonly disabled = input(false);
  readonly describedBy = input<string>();
  readonly confirmed = output<void>();

  protected readonly asking = signal(false);

  protected confirm(): void {
    this.asking.set(false);
    this.confirmed.emit();
  }
}
