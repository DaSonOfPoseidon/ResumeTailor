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
    <div class="top">
      <h1>Applications</h1>
      @if (list()) {
        <a routerLink="/applications/new" class="button primary">Add a posting</a>
      }
    </div>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @if (list(); as applications) {
      @if (applications.length === 0) {
        <p>There is nothing here yet. Add a job posting to see how you fit it.</p>
      }
      <ul>
        @for (a of applications; track a.id) {
          <li data-test="application">
            <div>
              <h2>
                <a [routerLink]="['/applications', a.id]">{{ a.title ?? 'Untitled posting' }}</a>
              </h2>
              <p class="note">
                @if (a.company) {
                  {{ a.company }},
                }
                added {{ date(a.createdAt) }}
              </p>
            </div>
            <div class="standing">
              @let state = a.run ? runText(a.run.status) : null;
              @if (a.score || !state) {
                <p><app-score-line [score]="a.score" /></p>
              }
              @if (state) {
                @let needsUser = a.run!.status === 'awaiting_user' || a.run!.status === 'failed';
                <p>
                  <span [class.highlight]="needsUser">{{ state }}</span>
                </p>
              }
            </div>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    ul {
      padding: 0;
      margin: 0;
      list-style: none;
    }
    // the posting at the left, and how the user stands to it at the right
    li {
      display: grid;
      grid-template-columns: minmax(0, 1fr) fit-content(60%);
      gap: var(--space-2) var(--space-4);
      align-items: center;
      max-width: none;
      padding: var(--space-3) 0;
      border-bottom: 1px solid var(--line);
      overflow-wrap: anywhere;
    }
    li:first-child {
      border-top: 1px solid var(--ink);
    }
    h2 {
      margin: 0;
      font-size: var(--step-1);
    }
    p {
      margin: 0;
    }
    .standing {
      text-align: right;
    }
    @media (max-width: 40rem) {
      li {
        grid-template-columns: minmax(0, 1fr);
      }
      .standing {
        text-align: left;
      }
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
