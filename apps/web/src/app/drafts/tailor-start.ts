import { Component, inject, input, OnInit, output, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { DraftStatusResponse } from '@resumetailor/shared';
import { ModelNote } from '../applications/model-note';
import { errorText } from '../shared/error-text';
import { DraftsApi } from './drafts-api';

// The button that has the resume written, after it says where the facts go
@Component({
  selector: 'app-tailor-start',
  imports: [ModelNote, RouterLink],
  template: `
    <app-model-note #models [tasks]="['tailor_entry', 'truth_check']" />
    <button
      type="button"
      class="primary"
      data-test="tailor"
      [disabled]="busy() || !models.ready()"
      (click)="start()"
    >
      Tailor a resume
    </button>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
      <p><a routerLink="/facts">Open your record</a></p>
    }
  `,
})
export class TailorStart {
  private readonly api = inject(DraftsApi);

  readonly applicationId = input.required<string>();
  readonly started = output<string>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async start(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.started.emit((await this.api.tailor(this.applicationId())).runId);
    } catch (error) {
      this.error.set(errorText(error));
    }
    this.busy.set(false);
  }
}

// The way from an application to its resume, or to the first one
@Component({
  selector: 'app-resume-link',
  imports: [RouterLink, TailorStart],
  template: `
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
      <button type="button" (click)="load()">Try again</button>
    }
    @if (status(); as s) {
      @if (s.draftId || writing(s)) {
        <a class="button primary" [routerLink]="['/applications', applicationId(), 'draft']">
          Open the resume
        </a>
      } @else {
        <app-tailor-start [applicationId]="applicationId()" (started)="open()" />
      }
    }
  `,
})
export class ResumeLink implements OnInit {
  private readonly api = inject(DraftsApi);
  private readonly router = inject(Router);

  readonly applicationId = input.required<string>();

  protected readonly status = signal<DraftStatusResponse | null>(null);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    void this.load();
  }

  protected writing = ({ tailor }: DraftStatusResponse) =>
    tailor !== null && ['queued', 'running', 'awaiting_user'].includes(tailor.status);

  protected open(): void {
    void this.router.navigate(['/applications', this.applicationId(), 'draft']);
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    try {
      this.status.set(await this.api.status(this.applicationId()));
    } catch (error) {
      this.error.set(errorText(error));
    }
  }
}
