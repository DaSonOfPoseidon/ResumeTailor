import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type {
  ApplicationResponse,
  FactsResponse,
  GapQuestionResponse,
  RequirementKind,
  RunResponse,
} from '@resumetailor/shared';
import { map } from 'rxjs';
import { FactsApi } from '../facts/facts-api';
import { ResumeLink } from '../drafts/tailor-start';
import { factText } from '../facts/fact-text';
import { errorText } from '../shared/error-text';
import { RunStatus } from '../shared/run-status';
import { VersionsList } from '../versions/versions-list';
import { ApplicationsApi } from './applications-api';
import { type AnsweringFact, GapQuestion } from './gap-question';
import { ModelNote, type ModelTask } from './model-note';
import { ScoreLine } from './score-line';
import { scoreLine, STATUS_WORDS } from './score-text';

const OPEN: readonly RunResponse['status'][] = ['queued', 'running', 'awaiting_user'];

// One application: how the applicant fits it, and why
@Component({
  selector: 'app-analysis-view',
  imports: [RouterLink, RunStatus, ScoreLine, ModelNote, GapQuestion, ResumeLink, VersionsList],
  template: `
    @if (loadError()) {
      <p role="alert" class="error">{{ loadError() }}</p>
      <div class="actions">
        <button type="button" (click)="load()">Load again</button>
        <a routerLink="/applications" class="button">All applications</a>
      </div>
    }
    @if (data(); as d) {
      <h1 tabindex="-1" #title>{{ d.title ?? (d.analysis ? 'Untitled posting' : 'Posting') }}</h1>
      @if (d.company) {
        <p class="company">{{ d.company }}</p>
      }
      @if (d.run && d.run.status !== 'succeeded') {
        <app-run-status [runId]="d.run.id" (ended)="ended($event)" />
      }
      <p class="statement" data-test="score"><app-score-line [score]="d.score" /></p>
      @if (change(); as c) {
        <p data-test="before">Before: {{ c.before }}. {{ c.cause }}</p>
      }

      @if (d.flags.length > 0) {
        <section class="flags" data-test="flags" aria-labelledby="flags">
          <h2 id="flags">Text that reads like instructions to an AI</h2>
          <ul>
            @for (flag of d.flags; track $index) {
              <li>
                <blockquote>{{ flag.quote }}</blockquote>
                @if (flag.hidden) {
                  <p class="note">This was hidden on the page, and was removed from the text.</p>
                }
              </li>
            }
          </ul>
        </section>
      }

      @if (d.analysis && !running()) {
        <section aria-labelledby="resume">
          <h2 id="resume">Resume</h2>
          <app-resume-link [applicationId]="applicationId()" />
        </section>
      }
      <app-versions-list [applicationId]="applicationId()" />

      @if (!running()) {
        <section aria-labelledby="update">
          <h2 id="update">Update the analysis</h2>
          @if (d.score) {
            <p>
              Calculating the score again uses no model. It counts the facts that you have approved
              for your answers. After other changes to your record, analyze again.
            </p>
          }
          <app-model-note #models [tasks]="tasks()" />
          <div class="actions">
            @if (d.score) {
              <button type="button" data-test="rescore" [disabled]="busy()" (click)="rescore()">
                Calculate score again
              </button>
            }
            <button
              type="button"
              data-test="analyze"
              [disabled]="busy() || !models.ready()"
              (click)="analyze()"
            >
              Analyze again
            </button>
          </div>
        </section>
      }
      @if (actionError()) {
        <p role="alert" class="error">{{ actionError() }}</p>
      }
      <p role="status" data-test="notice" tabindex="-1" #done>{{ notice() }}</p>

      @if (questions().length > 0 && facts(); as record) {
        <section aria-labelledby="questions">
          <h2 id="questions">Questions for you</h2>
          <ul>
            @for (q of questions(); track q.id) {
              <li data-test="question">
                <app-gap-question
                  [question]="q"
                  [requirement]="kindOf(q)"
                  [containers]="record.containers"
                  [fact]="answeringFact(q)"
                  [reload]="reload"
                  [keep]="keep"
                />
              </li>
            }
          </ul>
        </section>
      }

      @if (groups().length > 0) {
        <section data-test="requirements" aria-labelledby="requirements">
          <h2 id="requirements">Requirements</h2>
          @if (d.changedEvidence.length > 0) {
            <div data-test="changed">
              <app-model-note #changedModels [tasks]="tasks()" />
              <div class="actions">
                <button
                  type="button"
                  data-test="analyze-changed"
                  [disabled]="busy() || running() || !changedModels.ready()"
                  (click)="analyze()"
                >
                  Analyze again
                </button>
              </div>
            </div>
          }
          @for (group of groups(); track group.id) {
            <div class="group">
              @if (group.choice) {
                <h3>One of these</h3>
              }
              <ul>
                @for (item of group.items; track item.id) {
                  <li class="item" [class]="item.status ?? 'none'" data-test="item">
                    <span class="mark">{{
                      item.status ? statusWords[item.status] : 'Not compared yet'
                    }}</span>
                    <div>
                      <p class="term">{{ item.term }}</p>
                      <p class="note">{{ item.asked }}</p>
                      @for (quote of item.quotes; track $index) {
                        <blockquote>{{ quote }}</blockquote>
                      }
                      @if (item.changed) {
                        <p>
                          A fact that showed this has changed since the analysis. Analyze again to
                          compare the new wording.
                        </p>
                      } @else if (item.reason) {
                        <p>{{ item.reason }}</p>
                      }
                      @for (evidence of item.evidence; track evidence.id) {
                        <div class="evidence">
                          @if (evidence.text; as text) {
                            <p>From your record: {{ text.main }}</p>
                            @for (detail of text.details; track $index) {
                              <p class="note">{{ detail }}</p>
                            }
                            @if (evidence.retired) {
                              <p class="note">You have stopped using this fact.</p>
                            }
                          } @else {
                            <p class="note">
                              This fact has changed since the score was calculated.
                            </p>
                          }
                        </div>
                      }
                    </div>
                  </li>
                }
              </ul>
            </div>
          }
        </section>
      }

      @if (d.analysis && d.analysis.dropped.length > 0) {
        <section data-test="dropped" aria-labelledby="dropped">
          <h2 id="dropped">Quotes that could not be used</h2>
          <p>
            The analysis asked for these, but the posting does not have the words of its quote, or
            no quote of it was kept. Nothing is counted from them.
          </p>
          <ul>
            @for (dropped of d.analysis.dropped; track $index) {
              <li>
                {{ dropped.term }}
                @for (quote of dropped.quotes; track $index) {
                  <blockquote>{{ quote }}</blockquote>
                }
              </li>
            }
          </ul>
        </section>
      }

      <section aria-labelledby="posting">
        <h2 id="posting">Posting text</h2>
        @if (link(); as href) {
          <p>
            <a data-test="source" [href]="href" rel="noopener noreferrer">{{ href }}</a>
          </p>
        }
        <p class="note">As cleaned up for the analysis.</p>
        <!-- one line: whitespace inside pre is shown -->
        <pre data-test="posting" tabindex="0">{{ d.text }}</pre>
      </section>
    }
  `,
  styleUrl: './analysis.page.scss',
})
export class AnalysisView implements OnInit {
  private readonly api = inject(ApplicationsApi);
  private readonly factsApi = inject(FactsApi);
  private readonly injector = inject(Injector);

  readonly applicationId = input.required<string>();

  protected readonly data = signal<ApplicationResponse | null>(null);
  protected readonly facts = signal<FactsResponse | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly statusWords = STATUS_WORDS;
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');
  private readonly done = viewChild<ElementRef<HTMLElement>>('done');
  // counts the loads, so that the answer to an older one changes nothing
  private turn = 0;
  private left = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.left = true));
  }

  ngOnInit(): void {
    void this.load();
  }

  protected readonly running = computed(() => {
    const run = this.data()?.run;
    return run ? OPEN.includes(run.status) : false;
  });
  // once requirements were found, the posting is not read again
  protected readonly tasks = computed((): ModelTask[] =>
    this.data()?.analysis?.groups.length
      ? ['fit_assessment']
      : ['posting_analysis', 'fit_assessment'],
  );
  protected readonly link = computed(() => {
    const url = this.data()?.url;
    return url && /^https?:\/\//i.test(url) ? url : null;
  });
  protected readonly change = computed(() => {
    const history = this.data()?.history ?? [];
    const before = history.at(-2);
    const now = history.at(-1);
    return before && now
      ? {
          before: scoreLine(before.score),
          cause:
            now.source === 'analysis'
              ? 'Then it was analyzed again.'
              : 'Then it was calculated again, without a new analysis.',
        }
      : null;
  });
  protected readonly groups = computed(() => {
    const data = this.data();
    const assessed = new Map(data?.items.map((item) => [item.itemId, item]));
    return (data?.analysis?.groups ?? []).map(({ id, mode, items }) => ({
      id,
      choice: mode === 'any_of' && items.length > 1,
      items: items.map((requirement) => {
        const assessment = assessed.get(requirement.id);
        return {
          id: requirement.id,
          term: requirement.term,
          // a side of a choice without a quote is not said to be asked for
          asked:
            requirement.sourceQuotes.length === 0
              ? 'Not found in the posting'
              : requirement.importance === 'required'
                ? 'Required'
                : 'Preferred',
          quotes: requirement.sourceQuotes,
          status: assessment?.status ?? null,
          reason: assessment?.reason ?? '',
          changed: data?.changedEvidence.includes(requirement.id) ?? false,
          evidence: (assessment?.evidence ?? []).map((revisionId) => this.evidence(revisionId)),
        };
      }),
    }));
  });

  // Evidence names the version of a fact that was approved when the score was calculated
  private evidence(id: string) {
    const fact = this.facts()?.facts.find(({ current }) => current?.id === id);
    return {
      id,
      text: fact ? factText(fact.current!.payload) : null,
      retired: fact?.status === 'retired',
    };
  }

  // A run may settle a question while its form is open. It stays, and the API decides on submit.
  private readonly openForms = signal<GapQuestionResponse[]>([]);
  protected readonly questions = computed(() => {
    const asked = this.data()?.questions ?? [];
    const settled = this.openForms().filter(({ id }) => !asked.some((q) => q.id === id));
    return [...asked, ...settled];
  });
  protected readonly keep = (question: GapQuestionResponse, open: boolean) => {
    this.openForms.update((forms) => [
      ...forms.filter(({ id }) => id !== question.id),
      ...(open ? [question] : []),
    ]);
    // a settled question goes with its form, and with the focus if that was in it
    if (!open && !this.data()?.questions.some(({ id }) => id === question.id)) {
      afterNextRender(() => this.done()?.nativeElement.focus(), { injector: this.injector });
    }
  };

  protected kindOf({ itemId }: GapQuestionResponse): RequirementKind {
    const items = this.data()?.analysis?.groups.flatMap((group) => group.items) ?? [];
    return items.find(({ id }) => id === itemId)?.kind ?? 'other';
  }

  protected answeringFact({ itemId, answer }: GapQuestionResponse): AnsweringFact {
    const fact = this.facts()?.facts.find(({ id }) => id === answer?.factId);
    if (!fact) {
      return null;
    }
    if (!fact.current) {
      return 'waiting';
    }
    const item = this.data()?.items.find((assessed) => assessed.itemId === itemId);
    return item?.evidence.includes(fact.current.id) ? 'counted' : 'unused';
  }

  // Whether what the server has now is on the screen
  protected async load(): Promise<boolean> {
    if (this.left) {
      return false;
    }
    const turn = ++this.turn;
    try {
      const [data, facts] = await Promise.all([
        this.api.get(this.applicationId()),
        this.factsApi.list(),
      ]);
      if (turn !== this.turn) {
        return false;
      }
      this.data.set(data);
      this.facts.set(facts);
      this.loadError.set(null);
      return true;
    } catch (error) {
      if (turn === this.turn) {
        this.loadError.set(errorText(error));
      }
      return false;
    }
  }

  // after an answer, what was said about an earlier action is out of date
  protected readonly reload = () => {
    this.notice.set('');
    this.actionError.set(null);
    return this.load();
  };

  protected ended(status: RunResponse['status']): void {
    // a run that had ended before the page was loaded brings nothing new
    if (this.data()?.run?.status !== status) {
      void this.load();
    }
  }

  protected analyze(): Promise<void> {
    return this.act(async () => {
      await this.api.analyze(this.applicationId());
      await this.load();
      // the button goes while the analysis runs
      this.title()?.nativeElement.focus();
    });
  }

  protected rescore(): Promise<void> {
    return this.act(async () => {
      const calculations = this.data()?.history.length;
      await this.api.rescore(this.applicationId());
      if (await this.load()) {
        this.done()?.nativeElement.focus();
        this.notice.set(
          this.data()!.history.length === calculations
            ? 'Nothing has changed since the last calculation.'
            : 'The score was calculated again.',
        );
      }
    });
  }

  private async act(action: () => Promise<void>): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.actionError.set(null);
    this.notice.set('');
    try {
      await action();
    } catch (error) {
      // shows what the server has now, for example a run that is already going
      await this.load();
      this.actionError.set(errorText(error));
    }
    this.busy.set(false);
  }
}

// Another id in the address makes another view, so nothing of the last one stays or arrives late
@Component({
  selector: 'app-analysis-page',
  imports: [AnalysisView],
  template: `
    @for (id of ids(); track id) {
      <app-analysis-view [applicationId]="id" />
    }
  `,
})
export class AnalysisPage {
  protected readonly ids = toSignal(
    inject(ActivatedRoute).paramMap.pipe(map((params) => [params.get('id') ?? ''])),
    { initialValue: [] },
  );
}
