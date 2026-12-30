import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import type { DraftPreviewResponse } from '@resumetailor/shared';
import { errorText } from '../shared/error-text';
import { DraftsApi } from './drafts-api';

const REFRESH_MS = 600;
const RETRY_MS = 2_000;

type Shown = Omit<DraftPreviewResponse, 'pages'> & { urls: string[] };

// The pages of the draft as they would be printed. Each is shown as an image, so nothing in one can run.
@Component({
  selector: 'app-preview',
  template: `
    <div class="head">
      <h2 id="preview">Preview</h2>
      @if (shown()) {
        <button type="button" class="plain" data-test="larger" #larger (click)="toggle(larger)">
          {{ large() ? 'Back to the lines' : 'Larger preview' }}
        </button>
      }
    </div>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
      <button type="button" data-test="retry" (click)="load()">Try again</button>
    }
    @if (shown(); as p) {
      <p class="note" role="status">
        @if (old()) {
          These pages show an earlier version of your resume.
        }
      </p>
      @if (p.overflow) {
        <div data-test="overflow">
          <p>
            <span class="highlight"
              >Your resume does not fit on {{ target() === 1 ? '1 page' : '2 pages' }}.</span
            >
          </p>
          @if (p.overflow.unitIds.length > 0) {
            <p>These lines are past the end:</p>
            <ul>
              @for (id of p.overflow.unitIds; track id) {
                <li>
                  <button type="button" data-test="past" (click)="toLine(id)">
                    {{ lines().get(id) ?? 'A line' }}
                  </button>
                </li>
              }
            </ul>
          }
        </div>
      }
      <div
        class="sheets"
        [attr.tabindex]="large() ? 0 : null"
        [attr.role]="large() ? 'region' : null"
        [attr.aria-label]="large() ? 'Pages' : null"
      >
        @for (url of p.urls; track url) {
          <figure>
            <img
              [src]="url"
              [alt]="'Page ' + ($index + 1) + ' of ' + p.pageCount + ' of your resume'"
            />
            <figcaption class="note">Page {{ $index + 1 }} of {{ p.pageCount }}</figcaption>
          </figure>
        }
      </div>
    } @else if (!error()) {
      <p class="note" role="status">Making the preview…</p>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2) var(--space-3);
      align-items: center;
      justify-content: space-between;
      margin-bottom: var(--space-3);
    }
    h2 {
      margin: 0;
    }
    figure {
      margin: 0 0 var(--space-3);
    }
    img {
      display: block;
      width: 100%;
      background: var(--print);
      border: 1px solid var(--line);
    }
    // on a narrow screen a large page would be no larger than before: it is kept wide enough to be read, and
    // is scrolled sideways
    :host.large .sheets {
      overflow-x: auto;
    }
    :host.large img {
      min-width: 42rem;
    }
    ul {
      padding: 0;
      list-style: none;
    }
    li button {
      max-width: 100%;
      margin-bottom: var(--space-1);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
  host: { '[class.large]': 'large()' },
})
export class Preview {
  private readonly api = inject(DraftsApi);

  readonly draftId = input.required<string>();
  // of the draft on the page
  readonly revision = input.required<number>();
  readonly target = input.required<1 | 2>();
  // the text of each line, by its id
  readonly lines = input.required<ReadonlyMap<string, string>>();
  readonly goto = output<string>();

  // whether the pages are shown at the full width of the content, in place of the lines
  readonly large = signal(false);
  protected readonly shown = signal<Shown | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly old = computed(() => (this.shown()?.revision ?? 0) < this.revision());
  private timer: ReturnType<typeof setTimeout> | undefined;
  // counts the requests, so that an answer to an older one changes nothing
  private turn = 0;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  // how far down the lines were read when the pages took their place
  private scrolled = 0;

  constructor() {
    effect(() => {
      this.revision();
      untracked(() => this.schedule(REFRESH_MS));
    });
    inject(DestroyRef).onDestroy(() => {
      this.turn += 1;
      clearTimeout(this.timer);
      this.revoke();
    });
  }

  protected async load(): Promise<void> {
    clearTimeout(this.timer);
    const turn = ++this.turn;
    try {
      const { pages, ...rest } = await this.api.preview(this.draftId());
      // an older draft than the page shows: the newer one has its own request
      if (turn !== this.turn || rest.revision < this.revision()) {
        return;
      }
      this.revoke();
      this.error.set(null);
      this.shown.set({
        ...rest,
        urls: pages.map((svg) => URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))),
      });
    } catch (error) {
      if (turn !== this.turn) {
        return;
      }
      // replaced by another request, or the typesetter is busy
      if (error instanceof HttpErrorResponse && [409, 503].includes(error.status)) {
        this.schedule(RETRY_MS);
      } else {
        this.error.set(errorText(error));
      }
    }
  }

  protected toggle(button: HTMLButtonElement): void {
    const large = !this.large();
    if (large) {
      this.scrolled = window.scrollY;
    }
    this.large.set(large);
    afterNextRender(
      () => {
        if (large) {
          this.host.nativeElement.scrollIntoView();
        } else {
          window.scrollTo(0, this.scrolled);
        }
        // a press with a mouse leaves the focus in a field that is now hidden
        button.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  // the line is hidden while the pages are large
  protected toLine(id: string): void {
    this.large.set(false);
    this.goto.emit(id);
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.load(), ms);
  }

  private revoke(): void {
    for (const url of this.shown()?.urls ?? []) {
      URL.revokeObjectURL(url);
    }
  }
}
