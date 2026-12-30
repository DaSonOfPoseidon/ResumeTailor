import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ImportPage } from './import.page';

async function open(url = '/import', runs: { id: string; status: string }[] = []) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([
        { path: 'import', component: ImportPage },
        { path: 'facts', children: [] },
        { path: 'facts/doubles', children: [] },
      ]),
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  const harness = await RouterTestingHarness.create(url);
  const root = harness.routeNativeElement!;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  // each look at the page without a run asks for the unfinished imports
  const answerOpen = async (list = runs) => {
    http.expectOne('/api/import').flush({ runs: list });
    await settle();
  };
  if (!url.includes('run=')) {
    await answerOpen();
  }
  const choose = async () => {
    const picker = root.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, 'files', { value: [new File(['x'], 'cv.pdf')] });
    picker.dispatchEvent(new Event('change'));
    await settle();
    // this GET sets the cookie that the upload has to send back
    http.expectNone('/api/uploads');
    await answerOpen();
  };
  // what is asked once a run has succeeded
  const answerDone = async (
    runId: string,
    result: object | null = null,
    doubles: object = { merges: [], lines: [], toCompare: 0 },
  ) => {
    http.expectOne(`/api/import/${runId}`).flush({ result });
    http.expectOne('/api/facts/doubles').flush({ run: null, ...doubles });
    await settle();
  };
  const finish = async (runId = 'run-1') => {
    http.expectOne(`/api/runs/${runId}`).flush({ id: runId, status: 'succeeded', steps: [] });
    await settle();
  };
  return { harness, http, root, settle, choose, answerDone, finish };
}

const uploaded = {
  fileId: 'file-1',
  text: 'Robin Sample <b>bold</b>',
  contact: { name: 'Robin Sample', emails: ['robin@example.org'], phones: [] },
  savedContact: null,
};

describe('ImportPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('starts nothing before the contact details are confirmed, then sends what was corrected', async () => {
    const { http, root, settle, choose, finish, answerDone } = await open();
    await choose();
    const upload = http.expectOne('/api/uploads');
    expect((upload.request.body as FormData).get('file')).toBeInstanceOf(File);
    upload.flush(uploaded);
    await settle();

    const form = root.querySelector('form')!;
    const submit = async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await settle();
    };
    // nothing is saved yet, so there is nothing to choose
    expect(root.querySelector('[name="replaceContact"]')).toBeNull();
    const button = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(button.disabled).toBe(true);
    await submit();
    http.expectNone({ method: 'POST', url: '/api/import' });
    expect(root.querySelector('pre')!.textContent).toBe(uploaded.text);

    const phones = root.querySelector<HTMLTextAreaElement>('[name="phones"]')!;
    phones.value = ' (217) 555-0142 \n\n217 555 0143';
    const box = root.querySelector<HTMLInputElement>('[name="confirmed"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await settle();
    expect(phones.value).toContain('0143');
    expect(button.disabled).toBe(false);
    await submit();
    const start = http.expectOne({ method: 'POST', url: '/api/import' });
    expect(start.request.body).toEqual({
      fileId: 'file-1',
      contact: {
        name: 'Robin Sample',
        emails: ['robin@example.org'],
        phones: ['(217) 555-0142', '217 555 0143'],
        addressLines: [],
        urls: [],
      },
      replaceContact: false,
    });
    start.flush({ runId: 'run-1' });
    await settle();
    expect(TestBed.inject(Router).url).toBe('/import?run=run-1');
    await finish();
    await answerDone('run-1');
    expect(root.querySelector('[data-test="review"]')!.getAttribute('href')).toBe('/facts');
    expect(root.querySelector('a[href="/facts/gaps"]')!.textContent).toBe('Fill the gaps');
  });

  it.each([false, true])(
    'shows the saved contact details, and replaces them only when told to: %s',
    async (replace) => {
      const { http, root, settle, choose } = await open();
      await choose();
      const savedContact = {
        name: 'Robin Sample',
        emails: ['robin@example.com'],
        phones: ['(217) 555-0142'],
        addressLines: [],
        urls: ['https://example.org/<b>robin</b>'],
      };
      http.expectOne('/api/uploads').flush({ ...uploaded, savedContact });
      await settle();
      const saved = root.querySelector('[data-test="saved-contact"]')!;
      expect([...saved.querySelectorAll('li')].map((item) => item.textContent!.trim())).toEqual([
        'Robin Sample',
        'robin@example.com',
        '(217) 555-0142',
        'https://example.org/<b>robin</b>',
      ]);
      const tick = async (name: string) => {
        const box = root.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
        expect(box.checked).toBe(false);
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await settle();
      };
      if (replace) {
        await tick('replaceContact');
      }
      await tick('confirmed');
      root
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      const start = http.expectOne({ method: 'POST', url: '/api/import' });
      expect(start.request.body).toMatchObject({
        contact: { emails: ['robin@example.org'] },
        replaceContact: replace,
      });
    },
  );

  it.each([
    ['starts', { runId: 'run-1' }, { status: 201, statusText: 'Created' }],
    ['fails to start', { message: 'No model' }, { status: 500, statusText: 'Error' }],
  ])('pulls no one back who left before the import %s', async (_, body, response) => {
    const { harness, http, root, settle, choose } = await open();
    await choose();
    http.expectOne('/api/uploads').flush(uploaded);
    await settle();
    const box = root.querySelector<HTMLInputElement>('[name="confirmed"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await settle();
    root
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const start = http.expectOne({ method: 'POST', url: '/api/import' });
    await harness.navigateByUrl('/facts');
    start.flush(body, response);
    await settle();
    expect(TestBed.inject(Router).url).toBe('/facts');
  });

  it('leads back to an import that is not finished', async () => {
    const { root } = await open('/import', [{ id: 'run-3', status: 'awaiting_user' }]);
    const link = root.querySelector('[data-test="open-import"]')!;
    expect(link.getAttribute('href')).toBe('/import?run=run-3');
    expect(root.querySelector('input[type="file"]')).not.toBeNull();
  });

  it('shows why a file was refused, and lets the user choose again', async () => {
    const { http, root, settle, choose } = await open();
    await choose();
    http
      .expectOne('/api/uploads')
      .flush({ message: 'This file has no readable text.' }, { status: 422, statusText: 'No' });
    await settle();
    expect(root.querySelector('[role="alert"]')!.textContent).toContain('no readable text');
    expect(root.querySelector<HTMLInputElement>('input[type="file"]')!.disabled).toBe(false);
  });

  const added = (added: number, alreadyThere: number, toApprove: number) => ({
    added,
    alreadyThere,
    toApprove,
  });

  it.each([
    [
      added(21, 12, 2),
      'Added 21 new facts. 12 were already there; 2 of them got new details to approve.',
    ],
    [added(1, 1, 1), 'Added 1 new fact. 1 was already there; it got new details to approve.'],
    [added(0, 1, 0), 'No new facts were added. 1 was already there.'],
    [added(2, 0, 0), 'Added 2 new facts.'],
    [added(0, 0, 0), 'No new facts were added.'],
    [
      added(0, 3, 1),
      'No new facts were added. 3 were already there; 1 of them got new details to approve.',
    ],
  ])('says what the import added: %o', async (result, sentence) => {
    const { root, finish, answerDone } = await open('/import?run=run-1');
    await finish();
    await answerDone('run-1', result);
    expect(root.querySelector('[data-test="added"]')!.textContent!.trim()).toBe(sentence);
    expect(root.querySelector('a[href="/facts/doubles"]')).toBeNull();
  });

  it.each([
    ['to merge', { merges: [{}], lines: [], toCompare: 0 }],
    ['to decide', { merges: [], lines: [{}], toCompare: 0 }],
    ['to compare', { merges: [], lines: [], toCompare: 1 }],
  ])('links to the doubles where there is something %s', async (_, doubles) => {
    const { root, finish, answerDone } = await open('/import?run=run-1');
    await finish();
    await answerDone('run-1', null, doubles);
    expect(root.querySelector('a[href="/facts/doubles"]')!.textContent).toBe('Doubles');
    // an import from before the counts were kept says nothing of them
    expect(root.querySelector('[data-test="added"]')).toBeNull();
  });

  it('says nothing of what it can’t load', async () => {
    const { http, root, settle, finish } = await open('/import?run=run-1');
    await finish();
    http.expectOne('/api/import/run-1').flush(null, { status: 404, statusText: 'No' });
    http.expectOne('/api/facts/doubles').flush(null, { status: 500, statusText: 'No' });
    await settle();
    expect(root.querySelector('[data-test="added"]')).toBeNull();
    expect(root.querySelector('a[href="/facts/doubles"]')).toBeNull();
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows nothing of one import under another', async () => {
    const { harness, http, root, settle, finish, answerDone } = await open('/import?run=run-1');
    await finish();
    const late = http.expectOne('/api/import/run-1');
    const lateDoubles = http.expectOne('/api/facts/doubles');
    await harness.navigateByUrl('/import?run=run-2');
    await settle();
    late.flush({ result: added(5, 0, 0) });
    lateDoubles.flush({ run: null, merges: [{}], lines: [], toCompare: 0 });
    await settle();
    await finish('run-2');
    expect(root.querySelector('[data-test="added"]')).toBeNull();
    expect(root.querySelector('a[href="/facts/doubles"]')).toBeNull();
    await answerDone('run-2', added(1, 0, 0));
    expect(root.querySelector('[data-test="added"]')!.textContent!.trim()).toBe(
      'Added 1 new fact.',
    );
  });

  it('goes on following a run after a reload', async () => {
    const { http, root, settle } = await open('/import?run=run-7');
    await settle();
    http.expectOne('/api/runs/run-7').flush({
      id: 'run-7',
      status: 'failed',
      steps: [{ name: 's', status: 'failed', error: 'No model' }],
    });
    await settle();
    expect(root.textContent).toContain('This did not work: No model');
  });
});
