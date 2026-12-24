import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, output, signal } from '@angular/core';
import type { FinalizeResponse } from '@resumetailor/shared';
import { errorText } from '../shared/error-text';
import { DownloadButton } from '../versions/download-button';
import { DraftStore, entriesOf } from './draft-store';

type Places = { title: string; items: { target: string; label: string }[] };
// why no version was made, of the page as it then stood
type Refusal = { message: string; places: Places[]; of: string };

// what the API sends with a refusal, beside its message: the ids of what it is about
type Details = {
  open?: { entryId: string; unitId: string | null }[];
  overflow?: { sectionId: string; unitIds: string[] } | null;
  extraction?: {
    missing: string[];
    outOfOrder: string[];
    noHeadings: string[];
    contactFound: boolean;
  };
};

const NO_CONTACT = 'Your name or a contact detail is not in the PDF as written.';

// Finalizes the draft on the page, and says what was made or what stands in the way
@Component({
  selector: 'app-finalize',
  imports: [DownloadButton],
  template: `
    <button
      type="button"
      class="primary"
      data-test="finalize"
      [disabled]="off()"
      (click)="finalize()"
    >
      {{ busy() ? 'Finalizing…' : 'Finalize' }}
    </button>
    <div class="outcome">
      @if (open() > 0) {
        <p class="note" data-test="open-lines">
          {{ open() === 1 ? '1 line is' : open() + ' lines are' }} left to approve before you can
          finalize.
        </p>
      }
      <div role="status">
        @if (made(); as version) {
          <div data-test="ready">
            <p>Version {{ version.number }} is ready.</p>
            @if (version.warnings.length > 0) {
              <ul>
                @for (warning of version.warnings; track $index) {
                  <li data-test="warning">{{ warning }}</li>
                }
              </ul>
            }
            <app-download-button [versionId]="version.versionId" [number]="version.number" />
          </div>
        }
      </div>
      @if (shown(); as refusal) {
        <div role="alert" class="error" data-test="refusal">
          <p>{{ refusal.message }}</p>
          @for (group of refusal.places; track group.title) {
            <p>{{ group.title }}</p>
            <ul>
              @for (item of group.items; track item.target) {
                <li>
                  <button type="button" data-test="place" (click)="store.focus(item.target)">
                    {{ item.label }}
                  </button>
                </li>
              }
            </ul>
          }
        </div>
      }
    </div>
  `,
  // the button stands in the row of the count, and what it brings on a row of its own
  styles: `
    :host {
      display: contents;
    }
    .outcome {
      flex-basis: 100%;
    }
    ul {
      padding: 0;
      list-style: none;
    }
    li {
      margin-bottom: var(--space-1);
    }
    li button {
      text-align: left;
    }
  `,
})
export class Finalize {
  protected readonly store = inject(DraftStore);

  // after each try: a version may have been made, also where its answer was lost
  readonly tried = output<void>();

  protected readonly busy = signal(false);
  protected readonly made = signal<FinalizeResponse | null>(null);
  private readonly refusal = signal<Refusal | null>(null);
  // all that the draft says, as an approval or a check changes it without a new revision, and how many texts
  // wait to be saved, which can end without a change of the draft
  private readonly reads = computed(() =>
    JSON.stringify([this.store.draft(), this.store.typed().size]),
  );
  // of a page that has changed since, it says nothing
  protected readonly shown = computed(() => {
    const refusal = this.refusal();
    return refusal?.of === this.reads() ? refusal : null;
  });
  protected readonly open = this.store.openLines;
  protected readonly off = computed(
    () =>
      this.busy() ||
      this.open() > 0 ||
      this.store.writing() ||
      this.store.checking() ||
      [...this.store.typed().values()].some(({ state }) => state === 'saving'),
  );

  protected async finalize(): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.made.set(null);
    this.refusal.set(null);
    try {
      const answer = await this.store.finalize();
      if (typeof answer === 'string') {
        this.refuse(answer);
      } else {
        this.made.set(answer);
      }
    } catch (error) {
      this.explain(error);
    }
    this.busy.set(false);
    this.tried.emit();
  }

  private refuse(message: string, places: Places[] = []): void {
    this.refusal.set({ message, places, of: this.reads() });
  }

  private explain(error: unknown): void {
    const message = errorText(error);
    if (!(error instanceof HttpErrorResponse)) {
      this.refuse(message);
      return;
    }
    if (error.status === 409) {
      this.refuse(
        `${message}. Look it over, then finalize again. If it is refused again, reload the page.`,
      );
      return;
    }
    const { open = [], overflow, extraction } = (error.error ?? {}) as Details;
    const past = overflow?.unitIds.length ? overflow.unitIds : null;
    this.refuse(extraction?.contactFound === false ? `${message} ${NO_CONTACT}` : message, [
      ...this.places(
        'What is open:',
        open.map(({ entryId, unitId }) => unitId ?? entryId),
      ),
      ...this.places('These lines are past the end:', past ?? []),
      ...this.places(
        'This section is past the end:',
        overflow && !past ? [overflow.sectionId] : [],
      ),
      ...this.places('Not found in the PDF:', extraction?.missing ?? []),
      ...this.places('Out of order in the PDF:', extraction?.outOfOrder ?? []),
      ...this.places('Section headings not found in the PDF:', extraction?.noHeadings ?? []),
    ]);
  }

  // the ids of a refusal are of lines, of the headings of entries, and of sections
  private places(title: string, ids: string[]): Places[] {
    const { sections } = this.store.draft()!.document;
    const entries = entriesOf(this.store.draft()!.document);
    const items = ids.map((id) => {
      const line = this.store.units().find((unit) => unit.id === id);
      if (line) {
        return { target: `unit-${id}`, label: line.text };
      }
      const section = sections.find((one) => one.id === id);
      if (section) {
        return { target: `section-${id}`, label: section.heading };
      }
      const entry = entries.find((one) => one.id === id);
      const name = [entry?.title, entry?.org].filter(Boolean).join(', ');
      return { target: `entry-${id}`, label: name ? `The heading of ${name}` : 'A heading' };
    });
    return items.length > 0 ? [{ title, items }] : [];
  }
}
