import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import type { VersionSummary } from '@resumetailor/shared';
import { errorText } from '../shared/error-text';
import { DownloadButton } from './download-button';
import { VersionsApi } from './versions-api';

// The finalized versions of one application, the newest first
@Component({
  selector: 'app-versions-list',
  imports: [DownloadButton],
  template: `
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
      <button type="button" data-test="list-again" (click)="load()">Load the versions again</button>
    }
    @if (versions().length > 0) {
      <section aria-labelledby="versions">
        <h2 id="versions">Versions</h2>
        <ul>
          @for (version of versions(); track version.id) {
            <li data-test="version">
              <p>
                <strong>Version {{ version.number }}</strong
                >, {{ date(version.createdAt) }},
                {{ version.pageCount === 1 ? '1 page' : version.pageCount + ' pages' }}
              </p>
              @if (revision() !== null && version.draftRevision < revision()!) {
                <p class="note">Version {{ version.number }} is older than your draft.</p>
              }
              @if (version.factsChanged) {
                <p class="note">Facts changed since this version.</p>
              }
              <app-download-button [versionId]="version.id" [number]="version.number" />
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
    }
    section {
      padding-top: var(--space-3);
      margin-top: var(--space-4);
      border-top: 2px solid var(--ink);
    }
    h2 {
      margin-top: 0;
    }
    ul {
      padding: 0;
      list-style: none;
    }
    li {
      padding: var(--space-2) 0;
      border-bottom: 1px solid var(--line);
    }
    p {
      margin: 0 0 var(--space-1);
    }
  `,
})
export class VersionsList {
  private readonly api = inject(VersionsApi);

  readonly applicationId = input.required<string>();
  // of the draft on the page, where there is one
  readonly revision = input<number | null>(null);
  // changes when a version may have been made
  readonly made = input(0);

  protected readonly versions = signal<VersionSummary[]>([]);
  protected readonly error = signal<string | null>(null);
  // counts the loads, so that the answer to an older one changes nothing
  private turn = 0;

  constructor() {
    effect(() => {
      this.applicationId();
      this.made();
      untracked(() => void this.load());
    });
  }

  protected date(iso: string): string {
    return new Date(iso).toLocaleDateString('en-US', { dateStyle: 'medium' });
  }

  protected async load(): Promise<void> {
    const turn = ++this.turn;
    try {
      const versions = await this.api.list(this.applicationId());
      if (turn === this.turn) {
        this.versions.set(versions);
        this.error.set(null);
      }
    } catch (error) {
      if (turn === this.turn) {
        this.error.set(errorText(error));
      }
    }
  }
}
