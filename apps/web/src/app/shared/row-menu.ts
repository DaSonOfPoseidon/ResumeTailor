import {
  afterNextRender,
  Component,
  contentChildren,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import { ConfirmButton } from './confirm-button';

// How near the panel may come to the edge of the window, in pixels
const EDGE = 8;

// A button that opens the rare actions of one row. It closes after an action, except for one marked
// `data-stay` and while a question is asked in it. Where an action takes the focus from its button, the
// menu gives it back to its own, as long as the page leaves the menu there. For an action that is answered
// later, the page asks for that with `keep`.
@Component({
  selector: 'app-row-menu',
  // the actions are the page's own buttons, so the look of one in the menu can't be scoped to this template
  encapsulation: ViewEncapsulation.None,
  template: `
    <details #box (toggle)="toggled()">
      <summary [attr.aria-label]="label()">⋯</summary>
      <div class="panel" #panel (click)="acted($event)">
        <ng-content />
      </div>
    </details>
  `,
  host: {
    '(document:click)': 'clicked($event)',
    '(document:keydown.escape)': 'escaped()',
    '(focusout)': 'left($event)',
  },
  styles: `
    app-row-menu {
      display: inline-block;
      position: relative;
    }
    app-row-menu summary {
      padding: 0.2rem 0.6rem;
      border-radius: 6px;
      color: var(--quiet);
      font-size: 1.15rem;
      font-weight: 700;
      line-height: 1.3;
      list-style: none;
      cursor: pointer;
    }
    app-row-menu summary::-webkit-details-marker {
      display: none;
    }
    app-row-menu summary:hover,
    app-row-menu [open] > summary {
      background: color-mix(in srgb, var(--ink) 7%, var(--paper));
      color: var(--ink);
    }
    app-row-menu .panel {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      position: absolute;
      top: calc(100% + var(--space-1));
      right: 0;
      z-index: 2;
      width: max-content;
      min-width: 10rem;
      max-width: min(18rem, calc(100vw - 2rem));
      padding: var(--space-1);
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--paper);
      box-shadow: 0 6px 20px light-dark(#14283a2e, #0009);
      font-size: 1rem;
      text-align: left;
    }
    app-row-menu .panel app-confirm-button {
      flex-direction: column;
      align-items: stretch;
    }
    app-row-menu .panel [role='alert'] {
      padding: var(--space-1) var(--space-2);
      font-size: var(--step--1);
    }
    app-row-menu .panel button:not(.primary) {
      border-color: transparent;
      text-align: left;
      font-weight: 500;
    }
    app-row-menu .panel button.primary {
      text-align: left;
    }
  `,
})
export class RowMenu {
  // says which row the menu is for
  readonly label = input.required<string>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly life = inject(DestroyRef);
  private readonly box = viewChild.required<ElementRef<HTMLDetailsElement>>('box');
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private readonly questions = contentChildren(ConfirmButton, { descendants: true });
  // the button that was last used with the menu left open
  private stayed: HTMLElement | null = null;

  // every way of closing passes here
  protected toggled(): void {
    if (this.box().nativeElement.open) {
      this.place();
    } else {
      this.questions().forEach((question) => question.reset());
    }
  }

  // after the action's own handler has run
  protected acted(event: Event): void {
    const button = (event.target as HTMLElement).closest('button, a');
    if (!(button instanceof HTMLElement)) {
      return;
    }
    const asks =
      button.closest('app-confirm-button') !== null &&
      this.questions().some((question) => question.asking());
    if (asks || button.hasAttribute('data-stay')) {
      if (!asks) {
        this.stayed = button;
      }
      this.repair(() => (asks ? this.keeper() : this.usable(button)));
    } else {
      this.close();
      this.repair(() => null);
    }
  }

  // Once an action that keeps the menu open has been answered: the page may by then have moved the row, which
  // drops the focus, or turned the button off. The focus goes back to it, or else to another that stays.
  keep(): void {
    const button = this.stayed;
    // the answer may also come after the page was left, when nothing of the menu can be asked any more
    if (!this.life.destroyed && button && this.box().nativeElement.open) {
      this.repair(
        () =>
          this.usable(button) ??
          this.panel().nativeElement.querySelector<HTMLElement>('[data-stay]:not(:disabled)'),
      );
    }
  }

  // the click goes on to what it was for
  protected clicked(event: Event): void {
    if (this.box().nativeElement.open && !event.composedPath().includes(this.host)) {
      this.box().nativeElement.open = false;
    }
  }

  protected escaped(): void {
    if (this.box().nativeElement.open) {
      this.close();
    }
  }

  // the focus moved on, by the keyboard: the panel would lie over what comes next
  protected left({ relatedTarget }: FocusEvent): void {
    // a click on text that can't be focused gives the focus to what is around the menu
    if (
      relatedTarget instanceof Node &&
      !this.host.contains(relatedTarget) &&
      !relatedTarget.contains(this.host)
    ) {
      this.box().nativeElement.open = false;
    }
  }

  // Closes the panel, and takes the focus back to the button unless it has moved elsewhere
  private close(): void {
    const held = this.holdsFocus();
    this.box().nativeElement.open = false;
    if (held) {
      this.summary().focus();
    }
  }

  // also what is around the menu, where a click on its text puts the focus
  private holdsFocus(): boolean {
    const { activeElement } = document;
    return (
      activeElement === null ||
      this.host.contains(activeElement) ||
      activeElement.contains(this.host)
    );
  }

  // Once the page shows the change: what had the focus may then be gone, off or moved, which drops it
  private repair(target: () => HTMLElement | null): void {
    afterNextRender(
      () => {
        if (this.box().nativeElement.open) {
          this.place();
        }
        const { activeElement, body } = document;
        // a button that is off still has the focus until the browser takes it away
        if (
          activeElement === null ||
          activeElement === body ||
          activeElement.matches(':disabled')
        ) {
          (target() ?? this.summary()).focus();
        }
      },
      { injector: this.injector },
    );
  }

  private usable(button: HTMLElement): HTMLElement | null {
    return button.isConnected && !button.matches(':disabled') ? button : null;
  }

  // the button that leaves things as they are
  private keeper(): HTMLElement | null {
    return this.panel().nativeElement.querySelector('app-confirm-button button:not(.primary)');
  }

  private summary(): HTMLElement {
    return this.host.querySelector('summary')!;
  }

  // the panel stays in the window, however far to the left its button stands
  private place(): void {
    const { style } = this.panel().nativeElement;
    style.translate = '';
    const { left, width } = this.panel().nativeElement.getBoundingClientRect();
    if (width > 0 && left < EDGE) {
      style.translate = `${EDGE - left}px 0`;
    }
  }
}
