import { Component, ElementRef, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConfirmButton } from './confirm-button';
import { RowMenu } from './row-menu';

@Component({
  imports: [RowMenu, ConfirmButton],
  template: `
    <div tabindex="-1" data-test="around">
      <app-row-menu label="More actions for One">
        @if (!gone()) {
          <button type="button" data-test="plain" (click)="ran.push('plain')">Plain</button>
        }
        <button type="button" data-stay data-test="stay" (click)="ran.push('stay')">Up</button>
        <button type="button" data-stay data-test="other" (click)="ran.push('other')">Down</button>
        <button type="button" data-test="remove" (click)="gone.set(true)">Remove</button>
        <button type="button" data-test="vanish" [disabled]="gone()" (click)="gone.set(true)">
          Disable
        </button>
        <button
          type="button"
          data-stay
          data-test="top"
          [disabled]="gone()"
          (click)="gone.set(true)"
        >
          To the top
        </button>
        <button type="button" data-test="leave" (click)="elsewhere().nativeElement.focus()">
          Leave
        </button>
        <app-confirm-button
          label="Stop using"
          question="Stop using this?"
          (confirmed)="ran.push('confirmed')"
        />
      </app-row-menu>
    </div>
    <app-row-menu label="More actions for Two">
      <button type="button" data-test="two">Two</button>
    </app-row-menu>
    <button type="button" data-test="outside" (click)="ran.push('outside')" #out>Out</button>
  `,
})
class Host {
  readonly gone = signal(false);
  readonly ran: string[] = [];
  readonly elsewhere = viewChild.required<ElementRef<HTMLButtonElement>>('out');
  readonly menu = viewChild.required(RowMenu);
}

async function render() {
  const fixture = TestBed.createComponent(Host);
  const root = fixture.nativeElement as HTMLElement;
  document.body.append(root);
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const find = (name: string) => root.querySelector<HTMLElement>(`[data-test="${name}"]`)!;
  const menus = () => Array.from(root.querySelectorAll('details'));
  const summary = (index = 0) => root.querySelectorAll('summary')[index]!;
  // as a browser does it: what is clicked has the focus
  const press = async (element: HTMLElement) => {
    element.focus();
    element.click();
    await settle();
  };
  const open = (index = 0) => press(summary(index));
  const key = async (name: string) => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true }),
    );
    await settle();
  };
  return {
    fixture,
    root,
    find,
    menus,
    summary,
    press,
    open,
    key,
    ran: fixture.componentInstance.ran,
  };
}

describe('RowMenu', () => {
  afterEach(() => document.body.replaceChildren());

  it('is a button with a name of its own, closed at first', async () => {
    const { menus, summary, open } = await render();
    expect(summary().getAttribute('aria-label')).toBe('More actions for One');
    expect(menus()[0]!.open).toBe(false);
    await open();
    expect(menus()[0]!.open).toBe(true);
  });

  it('closes after an action, with the focus back on its button', async () => {
    const { menus, summary, find, press, open, ran } = await render();
    await open();
    await press(find('plain'));
    expect(ran).toEqual(['plain']);
    expect(menus()[0]!.open).toBe(false);
    expect(document.activeElement).toBe(summary());
  });

  it('stays open after an action that is marked to', async () => {
    const { menus, find, press, open, ran } = await render();
    await open();
    await press(find('stay'));
    expect(ran).toEqual(['stay']);
    expect(menus()[0]!.open).toBe(true);
    expect(document.activeElement).toBe(find('stay'));
  });

  it.each(['remove', 'vanish'])(
    'leaves no focus on nothing after the button "%s" is gone or off',
    async (name) => {
      const { summary, find, press, open } = await render();
      await open();
      await press(find(name));
      expect(document.activeElement).toBe(summary());
    },
  );

  it('gives the focus back to its button when an action that keeps it open goes off', async () => {
    const { menus, summary, find, press, open } = await render();
    await open();
    await press(find('top'));
    expect(menus()[0]!.open).toBe(true);
    expect(document.activeElement).toBe(summary());
  });

  it('leaves the focus where the action put it', async () => {
    const { menus, find, press, open } = await render();
    await open();
    await press(find('leave'));
    expect(menus()[0]!.open).toBe(false);
    expect(document.activeElement).toBe(find('outside'));
  });

  it('stays open while a question is asked, with the focus on what keeps things', async () => {
    const { menus, root, find, press, open } = await render();
    await open();
    await press(find('retire'));
    expect(menus()[0]!.open).toBe(true);
    expect(root.textContent).toContain('cannot be undone');
    expect(document.activeElement).toBe(find('keep'));
  });

  it.each([
    ['keep', []],
    ['confirm', ['confirmed']],
  ])('closes once the question is answered with "%s"', async (answer, done) => {
    const { menus, root, summary, find, press, open, ran } = await render();
    await open();
    await press(find('retire'));
    await press(find(answer));
    expect(ran).toEqual(done);
    expect(menus()[0]!.open).toBe(false);
    expect(root.textContent).not.toContain('cannot be undone');
    expect(document.activeElement).toBe(summary());
  });

  it('closes on Escape, with the focus back on its button', async () => {
    const { menus, summary, find, open, key } = await render();
    await open();
    find('plain').focus();
    await key('Escape');
    expect(menus()[0]!.open).toBe(false);
    expect(document.activeElement).toBe(summary());
  });

  it('closes on Escape after a click on its text, with the focus back on its button', async () => {
    const { menus, summary, find, open, key } = await render();
    await open();
    // where a browser puts the focus for a click on what can't have it
    find('around').focus();
    await key('Escape');
    expect(menus()[0]!.open).toBe(false);
    expect(document.activeElement).toBe(summary());
  });

  it('closes on Escape without taking the focus from elsewhere', async () => {
    const { menus, find, open, key } = await render();
    await open();
    // as a script moves it, which a click outside would not
    find('outside').focus();
    menus()[0]!.open = true;
    await key('Escape');
    expect(menus()[0]!.open).toBe(false);
    expect(document.activeElement).toBe(find('outside'));
  });

  it('closes on a click outside, which still does what it was for', async () => {
    const { menus, find, open, ran } = await render();
    await open();
    find('outside').click();
    expect(menus()[0]!.open).toBe(false);
    expect(ran).toEqual(['outside']);
  });

  it('stays open on a click on what is in it but does nothing', async () => {
    const { menus, root, find, press, open } = await render();
    await open();
    await press(find('retire'));
    root.querySelector<HTMLElement>('[role="alert"]')!.click();
    expect(menus()[0]!.open).toBe(true);
  });

  it('closes when the focus moves on, and not when it moves to what is around it', async () => {
    const { menus, find, open } = await render();
    await open();
    find('plain').focus();
    find('around').focus();
    expect(menus()[0]!.open).toBe(true);
    find('plain').focus();
    find('outside').focus();
    expect(menus()[0]!.open).toBe(false);
  });

  it.each(['Escape', 'a click outside'])(
    'takes back an unanswered question when it is closed by %s',
    async (how) => {
      const { root, find, press, open, key } = await render();
      await open();
      await press(find('retire'));
      if (how === 'Escape') {
        await key('Escape');
      } else {
        await press(find('outside'));
      }
      await open();
      expect(root.textContent).not.toContain('cannot be undone');
    },
  );

  it('takes back an unanswered question when its own button closes it', async () => {
    const { root, find, press, open } = await render();
    await open();
    await press(find('retire'));
    await open();
    expect(root.textContent).not.toContain('cannot be undone');
  });

  it.each([
    ['the row was moved', false, 'stay'],
    ['its button went off', true, 'other'],
  ])('gives the focus back after an answer that came later, where %s', async (_, off, target) => {
    const { fixture, find, press, open } = await render();
    await open();
    await press(find('stay'));
    // what the answer then does to the page
    (document.activeElement as HTMLElement).blur();
    (find('stay') as HTMLButtonElement).disabled = off;
    fixture.componentInstance.menu().keep();
    await fixture.whenStable();
    expect(document.activeElement).toBe(find(target));
  });

  it('takes no focus back after an answer, once the menu is closed', async () => {
    const { fixture, menus, find, press, open } = await render();
    await open();
    await press(find('stay'));
    await press(find('outside'));
    (document.activeElement as HTMLElement).blur();
    fixture.componentInstance.menu().keep();
    await fixture.whenStable();
    expect(menus()[0]!.open).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('does nothing for an answer that comes after it is gone', async () => {
    const { fixture, find, press, open } = await render();
    await open();
    await press(find('stay'));
    const menu = fixture.componentInstance.menu();

    fixture.destroy();

    expect(() => menu.keep()).not.toThrow();
  });

  it('has one menu open at a time', async () => {
    const { menus, open } = await render();
    await open(0);
    await open(1);
    expect(menus().map((menu) => menu.open)).toEqual([false, true]);
  });
});
