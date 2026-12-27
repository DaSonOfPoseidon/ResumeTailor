import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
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

  it('links to every page', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const links = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('nav a'),
      (a) => a.getAttribute('href'),
    );
    expect(links).toEqual([
      '/facts',
      '/import',
      '/applications',
      '/settings/providers',
      '/settings/models',
      '/settings/tasks',
      '/backups',
    ]);
  });
});
