import { Component, inject, input, signal } from '@angular/core';
import { errorText } from '../shared/error-text';
import { VersionsApi } from './versions-api';

// how long the saved file is kept for the browser, which may still be reading it
const KEPT_MS = 60_000;

// Saves the PDF of a version, or says why it can't
@Component({
  selector: 'app-download-button',
  template: `
    <button
      type="button"
      data-test="download"
      [attr.aria-label]="'Download PDF of version ' + number()"
      [disabled]="busy()"
      (click)="download()"
    >
      Download PDF
    </button>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
  `,
})
export class DownloadButton {
  private readonly api = inject(VersionsApi);

  readonly versionId = input.required<string>();
  readonly number = input.required<number>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async download(): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const { file, name } = await this.api.pdf(this.versionId());
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), KEPT_MS);
    } catch (error) {
      this.error.set(errorText(error));
    }
    this.busy.set(false);
  }
}
