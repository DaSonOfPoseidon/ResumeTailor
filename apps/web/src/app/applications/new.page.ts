import { Component, DestroyRef, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { errorText } from '../shared/error-text';
import { ApplicationsApi } from './applications-api';
import { ModelNote, type ModelTask } from './model-note';

// Paste a posting. The models are named before it can be sent, and naming them is also the GET that gets
// the XSRF cookie, without which the API refuses the POST.
@Component({
  selector: 'app-new-application-page',
  imports: [ModelNote],
  template: `
    <h1>Add a posting</h1>
    <p>Its requirements are compared with the facts that you have approved.</p>
    <form (submit)="create($event, models.ready())">
      <label>
        Text of the job posting
        <textarea name="text" rows="16" required></textarea>
      </label>
      <label>
        Link to the posting, if you have one
        <input name="url" type="url" maxlength="2000" autocomplete="off" />
      </label>
      <app-model-note #models [tasks]="tasks" />
      @if (error()) {
        <p role="alert" class="error">{{ error() }}</p>
      }
      <div class="actions">
        <button type="submit" class="primary" [disabled]="busy() || !models.ready()">
          Analyze posting
        </button>
      </div>
      <p role="status">{{ busy() ? 'Saving the posting.' : '' }}</p>
    </form>
  `,
})
export class NewApplicationPage {
  private readonly api = inject(ApplicationsApi);
  private readonly router = inject(Router);

  protected readonly tasks: readonly ModelTask[] = [
    'posting_analysis',
    'requirement_sorting',
    'fit_assessment',
  ];
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private left = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.left = true));
  }

  protected async create(event: Event, ready: boolean): Promise<void> {
    event.preventDefault();
    if (!ready || this.busy()) {
      return;
    }
    const data = new FormData(event.target as HTMLFormElement);
    this.busy.set(true);
    this.error.set(null);
    try {
      const { applicationId } = await this.api.create({
        text: String(data.get('text') ?? ''),
        url: String(data.get('url') ?? '').trim() || null,
      });
      // someone who went elsewhere in the meantime is not pulled back
      if (!this.left) {
        await this.router.navigate(['/applications', applicationId]);
      }
    } catch (error) {
      this.error.set(errorText(error));
    }
    this.busy.set(false);
  }
}
