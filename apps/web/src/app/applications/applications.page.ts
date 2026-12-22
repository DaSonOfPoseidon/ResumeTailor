import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ApplicationSummary } from '@resumetailor/shared';
import { errorText } from '../shared/error-text';
import { ApplicationsApi } from './applications-api';
import { ScoreLine } from './score-line';
import { runText } from './score-text';

// The postings, to find one again
@Component({
  selector: 'app-applications-page',
  imports: [RouterLink, ScoreLine],
  template: `
    <h1>Applications</h1>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @if (list(); as applications) {
      @if (applications.length === 0) {
        <p>There is nothing here yet. Add a job posting to see how you fit it.</p>
      }
      <a routerLink="/applications/new" class="button primary">Add a posting</a>
      <ul>
        @for (a of applications; track a.id) {
          <li data-test="application">
            <h2>
              <a [routerLink]="['/applications', a.id]">{{ a.title ?? 'Untitled posting' }}</a>
            </h2>
            <p class="note">
              @if (a.company) {
                {{ a.company }},
              }
              added {{ date(a.createdAt) }}
            </p>
            @let state = a.run ? runText(a.run.status) : null;
            @if (a.score || !state) {
              <p><app-score-line [score]="a.score" /></p>
            }
            @if (state) {
              <p>{{ state }}</p>
            }
          </li>
        }
      </ul>
    }
  `,
  styles: `
    ul {
      padding: 0;
      list-style: none;
    }
    li {
      padding: var(--space-3) 0;
      border-bottom: 1px solid var(--line);
      overflow-wrap: anywhere;
    }
    h2 {
      margin: 0;
      font-size: var(--step-1);
    }
    p {
      margin: 0;
    }
  `,
})
export class ApplicationsPage {
  private readonly api = inject(ApplicationsApi);

  protected readonly list = signal<ApplicationSummary[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly runText = runText;

  constructor() {
    void this.load();
  }

  protected date(iso: string): string {
    return new Date(iso).toLocaleDateString('en-US', { dateStyle: 'medium' });
  }

  private async load(): Promise<void> {
    try {
      this.list.set(await this.api.list());
    } catch (error) {
      this.error.set(errorText(error));
    }
  }
}
