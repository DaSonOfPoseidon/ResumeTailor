import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { DraftPreviewResponse } from '@resumetailor/shared';
import { Preview } from './preview';

const URL_OF = '/api/drafts/d1/preview';

const pages = (revision: number, change: Partial<DraftPreviewResponse> = {}) => ({
  revision,
  pages: ['<svg/>'],
  pageCount: 1,
  overflow: null,
  ...change,
});

async function open() {
  vi.useFakeTimers();
  let blobs = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++blobs}`);
  URL.revokeObjectURL = vi.fn();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(Preview);
  const set = async (name: string, value: unknown) => {
    fixture.componentRef.setInput(name, value);
    await tick();
  };
  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  fixture.componentRef.setInput('draftId', 'd1');
  fixture.componentRef.setInput('revision', 1);
  fixture.componentRef.setInput('target', 1);
  fixture.componentRef.setInput('lines', new Map([['u2', 'The last line']]));
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const images = () => Array.from(root.querySelectorAll('img')).map((i) => i.getAttribute('src'));
  const answer = async (body: unknown, status = 200) => {
    http.expectOne(URL_OF).flush(body as object, { status, statusText: 'x' });
    await tick();
  };
  return { http, fixture, set, tick, root, images, answer };
}

describe('Preview', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the pages as images, and revokes each when it is replaced or left', async () => {
    const { fixture, set, tick, root, images, answer } = await open();
    await tick(600);
    await answer(pages(1, { pages: ['<svg/>', '<svg/>'], pageCount: 2 }));
    expect(images()).toEqual(['blob:1', 'blob:2']);
    expect(root.querySelector('img')!.alt).toBe('Page 1 of 2 of your resume');

    await set('revision', 2);
    expect(root.textContent).toContain('earlier version');
    await tick(600);
    await answer(pages(2));

    expect(images()).toEqual(['blob:3']);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:2');
    expect(root.textContent).not.toContain('earlier version');
    fixture.destroy();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:3');
  });

  it('drops an answer for an older revision, and one that comes after a newer one', async () => {
    const { http, set, tick, images, answer } = await open();
    await tick(600);
    const first = http.expectOne(URL_OF);
    await set('revision', 2);
    first.flush(pages(1));
    await tick();
    expect(images()).toEqual([]);

    await tick(600);
    const older = http.expectOne(URL_OF);
    await set('revision', 3);
    await tick(600);
    await answer(pages(3));
    older.flush(pages(3));
    await tick();
    expect(images()).toEqual(['blob:1']);
  });

  it('tries again when it is busy, and keeps the last pages after a failure', async () => {
    const { set, tick, root, images, answer } = await open();
    await tick(600);
    await answer({ message: 'busy' }, 503);
    await tick(2_000);
    await answer({ message: 'replaced' }, 409);
    await tick(2_000);
    await answer(pages(1));

    await set('revision', 2);
    await tick(600);
    await answer({ message: 'The resume could not be typeset' }, 500);

    expect(images()).toEqual(['blob:1']);
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('could not be typeset');
    expect(root.textContent).toContain('earlier version');
    root.querySelector<HTMLButtonElement>('[data-test="retry"]')!.click();
    await tick();
    await answer(pages(2));
    expect(images()).toEqual(['blob:2']);
  });

  it('lists the lines past the page target, each a way to its card', async () => {
    const { fixture, tick, root, answer } = await open();
    const asked: string[] = [];
    fixture.componentInstance.goto.subscribe((id) => asked.push(id));
    await tick(600);
    await answer(pages(1, { pageCount: 2, overflow: { sectionId: 's', unitIds: ['u2'] } }));

    expect(root.textContent).toContain('does not fit on 1 page');
    root.querySelector<HTMLButtonElement>('[data-test="past"]')!.click();
    expect(asked).toEqual(['u2']);
  });

  it('shows the pages large in place of the lines, and goes back to where the page was', async () => {
    const scrolled = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true });
    const { fixture, tick, root, answer } = await open();
    const host = fixture.nativeElement as HTMLElement;
    host.scrollIntoView = vi.fn();
    await tick(600);
    expect(root.querySelector('[data-test="larger"]')).toBeNull();
    await answer(pages(1));
    const button = root.querySelector<HTMLButtonElement>('[data-test="larger"]')!;
    const sheets = root.querySelector('.sheets')!;
    expect(button.textContent!.trim()).toBe('Larger preview');
    expect(sheets.hasAttribute('tabindex')).toBe(false);

    button.click();
    await tick();
    expect(host.classList).toContain('large');
    expect(button.textContent!.trim()).toBe('Back to the lines');
    expect(host.scrollIntoView).toHaveBeenCalled();
    // a page wider than the screen is scrolled with the keys
    expect(sheets.getAttribute('tabindex')).toBe('0');
    expect(sheets.getAttribute('aria-label')).toBe('Pages');

    button.click();
    await tick();
    expect(host.classList).not.toContain('large');
    expect(scrolled).toHaveBeenCalledWith(0, 240);
    Reflect.deleteProperty(window, 'scrollY');
  });

  it('goes back to the lines before it goes to one of them', async () => {
    const { fixture, tick, root, answer } = await open();
    const host = fixture.nativeElement as HTMLElement;
    const asked: string[] = [];
    fixture.componentInstance.goto.subscribe((id) => asked.push(id));
    await tick(600);
    await answer(pages(1, { pageCount: 2, overflow: { sectionId: 's', unitIds: ['u2'] } }));

    root.querySelector<HTMLButtonElement>('[data-test="larger"]')!.click();
    await tick();
    root.querySelector<HTMLButtonElement>('[data-test="past"]')!.click();
    await tick();

    expect(host.classList).not.toContain('large');
    expect(asked).toEqual(['u2']);
  });
});
