import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';
import { GapsPage } from './facts/gaps.page';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('loads the page that fills the gaps when it is opened', async () => {
    const route = routes.find(({ path }) => path === 'facts/gaps')!;
    expect(await route.loadComponent!()).toBe(GapsPage);
  });

  const hrefs = (root: HTMLElement, nav: string) =>
    Array.from(root.querySelectorAll(`nav[aria-label="${nav}"] a`), (a) => a.getAttribute('href'));

  // `detectChanges` and not `whenStable`: a page's requests are never answered here
  async function open(url: string) {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl(url);
    // the settings shell renders its outlet first, and the page in the next pass
    fixture.detectChanges();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const marked = (root: HTMLElement, nav: string) =>
    Array.from(root.querySelectorAll(`nav[aria-label="${nav}"] a.active`), (a) => [
      a.getAttribute('href'),
      a.getAttribute('aria-current'),
    ]);

  it('links to the three sections', async () => {
    const root = await open('/applications');
    expect(hrefs(root, 'Main')).toEqual(['/applications', '/facts', '/settings/providers']);
  });

  it('opens the applications first', async () => {
    await open('/');
    expect(TestBed.inject(Router).url).toBe('/applications');
  });

  it.each([
    ['/applications', '/applications', 'page'],
    ['/applications/new', '/applications', 'true'],
    ['/facts', '/facts', 'page'],
    ['/facts/gaps', '/facts', 'true'],
    ['/import', '/facts', 'true'],
    ['/settings/providers', '/settings/providers', 'page'],
    ['/settings/tasks', '/settings/providers', 'true'],
    ['/backups', '/settings/providers', 'true'],
  ])('marks the section of %s', async (url, link, current) => {
    const root = await open(url);
    expect(marked(root, 'Main')).toEqual([[link, current]]);
  });

  it.each([
    ['/settings/providers', 'Providers'],
    ['/settings/models', 'Models'],
    ['/settings/tasks', 'Task models'],
    ['/backups', 'Backups'],
  ])('shows %s under the links to all settings pages', async (url, heading) => {
    const root = await open(url);
    expect(hrefs(root, 'Settings')).toEqual([
      '/settings/providers',
      '/settings/models',
      '/settings/tasks',
      '/backups',
    ]);
    expect(marked(root, 'Settings')).toEqual([[url, 'page']]);
    expect(root.querySelector('h1')!.textContent).toBe(heading);
  });

  it('shows the links between settings pages on those pages only', async () => {
    const root = await open('/applications');
    expect(root.querySelector('nav[aria-label="Settings"]')).toBeNull();
  });
});
