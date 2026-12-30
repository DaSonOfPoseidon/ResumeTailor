import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ApplicationSummary, Score } from '@resumetailor/shared';
import { ApplicationsPage } from './applications.page';

const score: Score = {
  eligibility: 'eligible',
  fit: 90,
  completeness: 20,
  lowConfidence: true,
  rankingScore: 18,
  state: 'assessed',
  unknownCount: 4,
};
const summary = (id: string, change: Partial<ApplicationSummary>): ApplicationSummary => ({
  id,
  title: null,
  company: null,
  createdAt: '2026-12-22T12:00:00Z',
  score: null,
  run: null,
  ...change,
});

async function render(list: ApplicationSummary[]) {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ApplicationsPage);
  fixture.detectChanges();
  http.expectOne('/api/applications').flush(list);
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const rows = () =>
    Array.from(root.querySelectorAll('[data-test="application"]'), (row) =>
      row.textContent!.replace(/\s+/g, ' ').trim(),
    );
  return { root, rows };
}

describe('ApplicationsPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('lists them in the order of the API, with their score or the state of their run', async () => {
    const { root, rows } = await render([
      summary('b', { title: 'Engineer', company: 'Example Works', score }),
      summary('a', { run: { id: 'r', status: 'running' } }),
      summary('c', {}),
    ]);
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toContain('Engineer');
    expect(rows()[0]).toContain('Example Works');
    expect(rows()[0]).toContain('2026');
    expect(rows()[0]).toContain('Fit 90');
    expect(rows()[0]).toContain('low confidence');
    expect(rows()[1]).toContain('Untitled posting');
    expect(rows()[1]).toContain('Being analyzed');
    expect(rows()[1]).not.toContain('Not analyzed yet');
    expect(rows()[2]).toContain('Not analyzed yet');
    expect(root.querySelector('[data-test="application"] a')!.getAttribute('href')).toBe(
      '/applications/b',
    );
  });

  it('keeps the score when a later run did not work', async () => {
    const { rows } = await render([summary('b', { score, run: { id: 'r', status: 'failed' } })]);
    expect(rows()[0]).toContain('Fit 90');
    expect(rows()[0]).toContain('The last analysis did not work');
  });

  it('highlights the state of a run that needs the user, and no other', async () => {
    const { root } = await render([
      summary('a', { run: { id: 'r', status: 'awaiting_user' } }),
      summary('b', { score, run: { id: 'r', status: 'failed' } }),
      summary('c', { run: { id: 'r', status: 'running' } }),
      summary('d', { score, run: { id: 'r', status: 'cancelled' } }),
      summary('e', { score }),
    ]);
    expect(
      Array.from(root.querySelectorAll('.highlight'), (marked) => marked.textContent!.trim()),
    ).toEqual(['Waits for your decision', 'The last analysis did not work']);
  });

  it('leads to a new posting when there is none', async () => {
    const { root } = await render([]);
    expect(root.textContent).toContain('nothing here yet');
    expect(root.querySelector('a')!.getAttribute('href')).toBe('/applications/new');
  });
});
