import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { VersionSummary } from '@resumetailor/shared';
import { VersionsList } from './versions-list';

const version = (number: number, change: Partial<VersionSummary> = {}): VersionSummary => ({
  id: `v${number}`,
  number,
  createdAt: '2026-01-05T12:00:00Z',
  pageCount: 1,
  draftRevision: 5,
  factsChanged: false,
  ...change,
});

const PDF = '/api/versions/v1/pdf';
const DAMAGED = 'The stored file is damaged, so it was not sent. Restore it from a backup.';

// what a click on a link with `download` would save
let saved: { name: string; href: string }[] = [];

async function open(list: VersionSummary[] | null = [version(1)], revision: number | null = null) {
  vi.useFakeTimers();
  saved = [];
  let blobs = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++blobs}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, href: this.href });
  });
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(VersionsList);
  fixture.componentRef.setInput('applicationId', 'a1');
  fixture.componentRef.setInput('revision', revision);
  const root = fixture.nativeElement as HTMLElement;
  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const listed = () => http.expectOne('/api/applications/a1/versions');
  const all = (selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const text = (element: Element = root) => (element.textContent ?? '').replace(/\s+/g, ' ').trim();
  const click = async (name: string, index = 0) => {
    all(`[data-test="${name}"]`)[index]!.click();
    await tick();
  };
  // a file is read, which takes more than the timers
  const read = async () => {
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.useFakeTimers();
    fixture.detectChanges();
  };
  await tick();
  if (list) {
    listed().flush(list);
    await tick();
  }
  return { http, fixture, root, tick, listed, all, text, click, read };
}

const pdf = () => new Blob(['%PDF-1.7'], { type: 'application/pdf' });
const failure = (body: string) => new Blob([body], { type: 'application/json' });

describe('VersionsList', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows each version with its number, date and pages', async () => {
    const { all, text } = await open([version(2, { pageCount: 2 }), version(1)]);

    expect(all('h2').map((h) => text(h))).toEqual(['Versions']);
    expect(all('[data-test="version"]').map((li) => text(li))).toEqual([
      'Version 2, Jan 5, 2026, 2 pages Download PDF',
      'Version 1, Jan 5, 2026, 1 page Download PDF',
    ]);
    expect(all('[data-test="download"]').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Download PDF of version 2',
      'Download PDF of version 1',
    ]);
  });

  it('shows nothing while there is no version', async () => {
    const { root } = await open([]);

    expect(root.textContent?.trim()).toBe('');
  });

  it('says of a version that the facts or the draft changed since it', async () => {
    const { all, text, fixture, tick } = await open(
      [version(2, { draftRevision: 6 }), version(1, { factsChanged: true })],
      6,
    );
    const [newest, oldest] = all('[data-test="version"]').map((li) => text(li));

    expect(newest).not.toContain('older than your draft');
    expect(newest).not.toContain('Facts changed');
    expect(oldest).toContain('Version 1 is older than your draft.');
    expect(oldest).toContain('Facts changed since this version.');

    fixture.componentRef.setInput('revision', 7);
    await tick();
    expect(text(all('[data-test="version"]')[0]!)).toContain('Version 2 is older than your draft.');
  });

  it('says nothing about a draft that the page does not have', async () => {
    const { root } = await open([version(1)]);

    expect(root.textContent).not.toContain('older than your draft');
  });

  it('reads the list again when a version may have been made, and keeps the newest answer', async () => {
    const { fixture, tick, listed, all } = await open([]);

    fixture.componentRef.setInput('made', 1);
    await tick();
    const older = listed();
    fixture.componentRef.setInput('made', 2);
    await tick();
    listed().flush([version(2), version(1)]);
    older.flush([version(1)]);
    await tick();

    expect(all('[data-test="version"]')).toHaveLength(2);
  });

  it('shows a failure to read the list, and reads it again', async () => {
    const { listed, tick, click, all, text, root } = await open(null);
    listed().flush({ message: 'No database' }, { status: 503, statusText: 'x' });
    await tick();

    expect(text(root.querySelector('[role="alert"]')!)).toBe('No database');
    await click('list-again');
    listed().flush([version(1)]);
    await tick();

    expect(all('[data-test="version"]')).toHaveLength(1);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('saves the PDF under the name that the server gives it', async () => {
    const { http, click, all, tick } = await open();

    await click('download');
    await click('download');
    const request = http.expectOne(PDF);
    expect(request.request.method).toBe('GET');
    expect(request.request.responseType).toBe('blob');
    expect((all('[data-test="download"]')[0] as HTMLButtonElement).disabled).toBe(true);
    const disposition = `attachment; filename="Zoe_Sample_Resume.pdf"; filename*=UTF-8''Zo%C3%AB_Sample_Resume.pdf`;
    request.flush(pdf(), { headers: { 'Content-Disposition': disposition } });
    await tick();

    expect(saved).toEqual([{ name: 'Zoë_Sample_Resume.pdf', href: 'blob:1' }]);
    expect((all('[data-test="download"]')[0] as HTMLButtonElement).disabled).toBe(false);
    // not at once: a browser may still be reading it
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await tick(60_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
  });

  it.each([
    [`attachment; filename="Robin_Sample_Resume.pdf"`, 'Robin_Sample_Resume.pdf'],
    [null, 'Resume.pdf'],
  ])('names the file of the header %s %s', async (header, name) => {
    const { http, click, read } = await open();

    await click('download');
    const headers = header === null ? undefined : { 'Content-Disposition': header };
    http.expectOne(PDF).flush(pdf(), { headers });
    await read();

    expect(saved.map((file) => file.name)).toEqual([name]);
  });

  it.each([
    [500, failure(JSON.stringify({ statusCode: 500, message: DAMAGED })), DAMAGED],
    [
      403,
      failure(JSON.stringify({ error: 'forbidden' })),
      'The request failed (HTTP 403: forbidden)',
    ],
    [502, failure('<html>Bad gateway</html>'), 'The request failed (HTTP 502)'],
  ])('shows why a download failed with %i, and saves no file', async (status, body, message) => {
    const { http, click, read, root, text } = await open();

    await click('download');
    http.expectOne(PDF).flush(body, { status, statusText: 'x' });
    await read();

    expect(text(root.querySelector('[role="alert"]')!)).toBe(message);
    expect(saved).toEqual([]);

    // and the next try starts without that message
    await click('download');
    expect(root.querySelector('[role="alert"]')).toBeNull();
    http.expectOne(PDF).flush(pdf());
    await read();
    expect(saved).toHaveLength(1);
  });

  it('says that the server could not be reached', async () => {
    const { http, click, read, root } = await open();

    await click('download');
    http.expectOne(PDF).error(new ProgressEvent('error'));
    await read();

    expect(root.querySelector('[role="alert"]')!.textContent).toContain('could not be reached');
    expect(saved).toEqual([]);
  });
});
