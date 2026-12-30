import { Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type {
  ConfirmedContact,
  ImportCounts,
  OpenImportsResponse,
  RunResponse,
  UploadResponse,
} from '@resumetailor/shared';
import { map } from 'rxjs';
import { errorText } from '../shared/error-text';
import { RunStatus } from '../shared/run-status';
import { FactsApi, hasDoubles } from './facts-api';

const LISTS = [
  { key: 'emails', label: 'Emails' },
  { key: 'phones', label: 'Phone numbers' },
  { key: 'addressLines', label: 'Address' },
  { key: 'urls', label: 'Profile links' },
] as const;

const detailsOf = ({ name, emails, phones, addressLines, urls }: ConfirmedContact) => [
  name,
  ...emails,
  ...phones,
  ...addressLines,
  ...urls,
];

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

// What the import did, in words
function countsText({ added, alreadyThere, toApprove }: ImportCounts): string {
  const first =
    added === 0
      ? 'No new facts were added.'
      : `Added ${added} new ${added === 1 ? 'fact' : 'facts'}.`;
  if (alreadyThere === 0) {
    return first;
  }
  // "there", not "in your record": a repeat within the file and a line that was dropped count too
  const there = `${alreadyThere} ${alreadyThere === 1 ? 'was' : 'were'} already there`;
  if (toApprove === 0) {
    return `${first} ${there}.`;
  }
  const got = alreadyThere === 1 ? 'it' : `${toApprove} of them`;
  return `${first} ${there}; ${got} got new details to approve.`;
}

// Upload a resume, confirm the contact details, follow the import
@Component({
  selector: 'app-import-page',
  imports: [RouterLink, RunStatus],
  template: `
    <h1>Import a resume</h1>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @if (runId(); as id) {
      <app-run-status [runId]="id" (ended)="ended(id, $event)" />
      @if (outcome() === 'succeeded') {
        @if (added(); as sentence) {
          <p data-test="added">{{ sentence }}</p>
        }
        @if (doubled()) {
          <p>
            Something may be in your record twice:
            <a routerLink="/facts/doubles">Doubles</a>
          </p>
        }
        <p>
          Nothing is used until you approve it. <a routerLink="/facts/gaps">Fill the gaps</a> on
          your record then asks for what the facts lack.
        </p>
        <a routerLink="/facts" class="button primary" data-test="review">Review the facts</a>
      } @else if (outcome()) {
        <a routerLink="/import" class="button">Import a resume</a>
      }
    } @else if (uploaded(); as file) {
      <form (submit)="start($event, file)">
        <h2 class="ruled">Contact details in this file</h2>
        <p class="note">
          These are removed from the text before a model outside your network sees it. Check that
          everything from your resume is here. Put each one on its own line.
        </p>
        <label>
          Name
          <input name="name" [value]="file.contact.name ?? ''" autocomplete="off" />
        </label>
        <div class="fields">
          @for (list of lists; track list.key) {
            <label>
              {{ list.label }}
              <textarea
                [name]="list.key"
                rows="2"
                [value]="(file.contact[list.key] ?? []).join('\\n')"
              ></textarea>
            </label>
          }
        </div>
        @if (file.savedContact; as saved) {
          <section data-test="saved-contact">
            <h3>On your resumes now</h3>
            <ul>
              @for (detail of detailsOf(saved); track $index) {
                <li>{{ detail }}</li>
              }
            </ul>
            <p class="note">These stay as they are, unless you replace them.</p>
            <label class="check">
              <input type="checkbox" name="replaceContact" />
              Replace them with the details from this file
            </label>
          </section>
        }
        <details>
          <summary>Show the text that was read from the file</summary>
          <pre tabindex="0">{{ file.text }}</pre>
        </details>
        <label class="check">
          <input
            type="checkbox"
            name="confirmed"
            [checked]="confirmed()"
            (change)="confirmed.set(box.checked)"
            #box
          />
          These are all the contact details in my resume
        </label>
        <div class="actions">
          <button type="submit" class="primary" [disabled]="!confirmed() || busy()">
            Import resume
          </button>
          <button type="button" [disabled]="busy()" (click)="reset()">Choose another file</button>
        </div>
      </form>
    } @else {
      @for (run of open(); track run.id) {
        <p>
          <a routerLink="/import" [queryParams]="{ run: run.id }" data-test="open-import">{{
            run.status === 'awaiting_user'
              ? 'An import waits for your decision'
              : 'An import is still running'
          }}</a>
        </p>
      }
      <p>
        Its jobs, results, education and skills become separate facts. You review each one before it
        is used in an application.
      </p>
      <label class="file">
        PDF or Word document, up to 10 MB
        <input
          type="file"
          name="file"
          accept=".pdf,.docx"
          [disabled]="busy()"
          (change)="upload(picker)"
          #picker
        />
      </label>
      @if (busy()) {
        <p role="status">Reading the file.</p>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: 42rem;
      overflow-wrap: anywhere;
    }
    // what is saved already, apart from what the file holds
    [data-test='saved-contact'] {
      padding: var(--space-3);
      margin-bottom: var(--space-3);
      border-radius: 6px;
      background: var(--raised);
    }
    [data-test='saved-contact'] h3 {
      margin-top: 0;
    }
    [data-test='saved-contact'] ul {
      padding-left: var(--space-3);
    }
    [data-test='saved-contact'] label {
      margin-bottom: 0;
    }
    details {
      margin-bottom: var(--space-3);
    }
    summary {
      width: fit-content;
      color: var(--action);
      cursor: pointer;
    }
    pre {
      max-height: 20rem;
      overflow: auto;
      padding: var(--space-2);
      border-radius: 6px;
      background: var(--raised);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .file {
      padding: var(--space-4) var(--space-3);
      border: 2px dashed var(--field);
      border-radius: 6px;
      background: var(--raised);
    }
  `,
})
export class ImportPage {
  private readonly api = inject(FactsApi);
  private readonly router = inject(Router);

  protected readonly lists = LISTS;
  protected readonly detailsOf = detailsOf;
  // in the address, so a reload goes on following the run
  protected readonly runId = toSignal(
    inject(ActivatedRoute).queryParamMap.pipe(map((params) => params.get('run'))),
    { initialValue: null },
  );
  protected readonly uploaded = signal<UploadResponse | null>(null);
  protected readonly confirmed = signal(false);
  protected readonly busy = signal(false);
  protected readonly outcome = signal<RunResponse['status'] | null>(null);
  // of the import that is followed, once it succeeded
  protected readonly added = signal<string | null>(null);
  protected readonly doubled = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly open = signal<OpenImportsResponse['runs']>([]);
  private left = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.left = true));
    effect(() => {
      const following = this.runId() !== null;
      untracked(() => {
        this.outcome.set(null);
        this.added.set(null);
        this.doubled.set(false);
        if (!following) {
          this.loadOpen().catch((error: unknown) => this.error.set(errorText(error)));
        }
      });
    });
  }

  protected async ended(runId: string, status: RunResponse['status']): Promise<void> {
    this.outcome.set(status);
    if (status !== 'succeeded') {
      return;
    }
    // a help beside the facts: what can't be loaded is not said
    const [added, doubled] = await Promise.all([
      this.api.importResult(runId).then(
        ({ result }) => result && countsText(result),
        () => null,
      ),
      this.api.doubles().then(hasDoubles, () => false),
    ]);
    // another import can be followed by now
    if (this.runId() === runId) {
      this.added.set(added);
      this.doubled.set(doubled);
    }
  }

  private async loadOpen(): Promise<void> {
    this.open.set((await this.api.openImports()).runs);
  }

  protected reset(): void {
    this.uploaded.set(null);
    this.confirmed.set(false);
    this.error.set(null);
  }

  protected async upload(picker: HTMLInputElement): Promise<void> {
    const file = picker.files?.[0];
    if (!file) {
      return;
    }
    this.reset();
    this.busy.set(true);
    try {
      // the API sets the XSRF cookie on a GET, and refuses an upload without it
      await this.loadOpen();
      this.uploaded.set(await this.api.upload(file));
    } catch (error) {
      this.error.set(errorText(error));
      // so that choosing the same file again is a change
      picker.value = '';
    }
    this.busy.set(false);
  }

  protected async start(event: Event, file: UploadResponse): Promise<void> {
    event.preventDefault();
    if (!this.confirmed() || this.busy()) {
      return;
    }
    const data = new FormData(event.target as HTMLFormElement);
    const text = (name: string) => String(data.get(name) ?? '');
    this.busy.set(true);
    this.error.set(null);
    try {
      const { runId } = await this.api.startImport({
        fileId: file.fileId,
        contact: {
          name: text('name').trim(),
          emails: linesOf(text('emails')),
          phones: linesOf(text('phones')),
          addressLines: linesOf(text('addressLines')),
          urls: linesOf(text('urls')),
        },
        replaceContact: data.has('replaceContact'),
      });
      this.reset();
      // someone who went elsewhere in the meantime is not pulled back
      if (!this.left) {
        await this.router.navigate(['/import'], { queryParams: { run: runId } });
      }
    } catch (error) {
      this.error.set(errorText(error));
    }
    this.busy.set(false);
  }
}
