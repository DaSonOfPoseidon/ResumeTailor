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
  return { harness, http, root, settle, choose };
}

const uploaded = {
  fileId: 'file-1',
  text: 'Robin Sample <b>bold</b>',
  contact: { name: 'Robin Sample', emails: ['robin@example.org'], phones: [] },
};

describe('ImportPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('starts nothing before the contact details are confirmed, then sends what was corrected', async () => {
    const { http, root, settle, choose } = await open();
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
    });
    start.flush({ runId: 'run-1' });
    await settle();
    expect(TestBed.inject(Router).url).toBe('/import?run=run-1');
    http.expectOne('/api/runs/run-1').flush({ id: 'run-1', status: 'succeeded', steps: [] });
    await settle();
    expect(root.querySelector('[data-test="review"]')!.getAttribute('href')).toBe('/facts');
    expect(root.querySelector('a[href="/facts/gaps"]')!.textContent).toBe('Fill the gaps');
  });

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
