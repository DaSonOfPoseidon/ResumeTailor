import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ItemAssessment,
  PostingAnalysis,
  type ApplicationResponse,
  type ApplicationStartedResponse,
  type ApplicationSummary,
  type ContactInfo,
  type GapAnswerRequest,
  type Requirement,
} from '@resumetailor/shared';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db/client.js';
import { fact, factRevision, factRevisionDecision, profile, skill } from '../db/schema/facts.js';
import { aiCall } from '../db/schema/llm.js';
import {
  application,
  gapQuestion,
  jobPosting,
  jobPostingRevision,
  scoringVersion,
  strengthAssessment,
} from '../db/schema/postings.js';
import { workflowRun } from '../db/schema/workflow.js';
import { storableText } from '../db/storable.js';
import { FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { type StepContext, WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { LlmService } from '../llm/llm.module.js';
import { orNull } from '../llm/tasks/fields.js';
import { type AssessedFit, fitAssessmentTask, type FitInput } from '../llm/tasks/fit-assessment.js';
import { type AnalyzedPosting, postingAnalysisTask } from '../llm/tasks/posting-analysis.js';
import { compareScores, scoreApplication } from '../scoring/score.js';
import { type Answer, canShow, settleItems } from '../scoring/settle.js';
import { normalizePosting } from './normalize.js';
import { checkQuotes, dedupeRequirements } from './requirements.js';

const WORKFLOW = 'analyze';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;
// about 12,000 tokens; the longest postings have a third of it
const MAX_TEXT_CHARS = 50_000;
const Items = z.array(ItemAssessment);

// Years are counted from dated work, so they belong to experience and to no degree or permit
function yearsOf({ kind, minYears }: Pick<Requirement, 'kind'> & { minYears: number }) {
  return minYears > 0 && ['years', 'skill', 'other'].includes(kind)
    ? { kind: 'years' as const, minYears }
    : // without a number there is nothing to count, so it is judged like a skill
      { kind: kind === 'years' ? ('skill' as const) : kind, minYears: null };
}

const withIds = ({ title, company, groups }: AnalyzedPosting): PostingAnalysis => ({
  title: orNull(title),
  company: orNull(company),
  groups: groups
    .filter(({ items }) => items.length > 0)
    .map((group) => ({
      ...group,
      id: randomUUID(),
      items: group.items.map((item) => ({
        ...item,
        ...yearsOf(item),
        id: randomUUID(),
      })),
    })),
  dropped: [],
});

const answersOf = (
  questions: readonly Pick<typeof gapQuestion.$inferSelect, 'itemId' | 'answer' | 'factId'>[],
) =>
  questions.flatMap(({ itemId, answer, factId }): Answer[] =>
    answer ? [{ itemId, answer, factId }] : [],
  );

const questionFor = ({ term, minYears }: Requirement) =>
  minYears === null
    ? `The posting asks for this: ${term}. Does it apply to you?`
    : `The posting asks for at least ${minYears} ${minYears === 1 ? 'year' : 'years'} of this: ${term}. Do you have them?`;

// Job postings and how well the approved facts fit them. A model reads and compares; the scores, and what
// may count as met, are up to code (scoring/).
@Injectable()
export class ApplicationsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly facts: FactService,
    private readonly llm: LlmService,
    private readonly workflows: WorkflowService,
    private readonly registry: WorkflowRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(WORKFLOW, [
      {
        name: 'posting_analysis',
        handler: (ctx) => this.readPosting(ctx),
        onDone: async (tx, output, ctx) => {
          await tx
            .update(application)
            .set({ analysis: PostingAnalysis.parse(output) })
            .where(eq(application.id, ctx.subjectId!));
        },
      },
      { name: 'fit_assessment', handler: (ctx) => this.compareFacts(ctx) },
      {
        name: 'score',
        handler: () => Promise.resolve(null),
        onDone: (tx, _, ctx) =>
          this.saveScore(tx, ctx.subjectId!, Items.parse(ctx.previous.fit_assessment)),
      },
    ]);
  }

  async create(raw: string, url: string | null): Promise<ApplicationStartedResponse> {
    const { text, flags } = normalizePosting(raw);
    if (text === '') {
      throw new UnprocessableEntityException('This posting has no readable text');
    }
    if (text.length > MAX_TEXT_CHARS) {
      throw new UnprocessableEntityException(
        `This posting is too long: ${text.length} characters, and at most ${MAX_TEXT_CHARS} can be read. Paste only the part about the job.`,
      );
    }
    return this.db.transaction(async (tx) => {
      const [posting] = await tx.insert(jobPosting).values({ url }).returning();
      const [revision] = await tx
        .insert(jobPostingRevision)
        .values({ jobPostingId: posting!.id, number: 1, raw: storableText(raw), text, flags })
        .returning({ id: jobPostingRevision.id });
      const [created] = await tx
        .insert(application)
        .values({ jobPostingRevisionId: revision!.id })
        .returning({ id: application.id });
      const runId = await this.workflows.startRun(WORKFLOW, created!.id, tx);
      return { applicationId: created!.id, runId };
    });
  }

  // Compares the facts again, for example after more of them were approved. The posting is not read again
  // once requirements were found in it, so they and the user's answers stay.
  async analyze(applicationId: string): Promise<string> {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, applicationId);
      const open = await tx
        .select({ id: workflowRun.id })
        .from(workflowRun)
        .where(
          and(
            eq(workflowRun.kind, WORKFLOW),
            eq(workflowRun.subjectId, applicationId),
            inArray(workflowRun.status, [...OPEN]),
          ),
        )
        .limit(1);
      if (open.length > 0) {
        throw new ConflictException('This application is already being analyzed');
      }
      return this.workflows.startRun(WORKFLOW, applicationId, tx);
    });
  }

  // Calculates the score again from the last comparison, with what the user answered and approved since
  async score(applicationId: string): Promise<void> {
    await this.db.transaction((tx) => this.saveScore(tx, applicationId));
  }

  async answer(questionId: string, request: GapAnswerRequest): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ applicationId: gapQuestion.applicationId })
        .from(gapQuestion)
        .where(eq(gapQuestion.id, questionId));
      if (!found) {
        throw new NotFoundException(`No question ${questionId}`);
      }
      const { applicationId } = found;
      // answers and scores of one application come one after another
      const { analysis } = await this.lock(tx, applicationId);
      const question = (await this.questions(tx, applicationId)).find(
        ({ id }) => id === questionId,
      );
      if (question?.factId) {
        throw new ConflictException(
          'You answered this with a fact. Change or reject that fact in your record.',
        );
      }
      const asked = analysis?.groups
        .flatMap(({ items }) => items)
        .find(({ id }) => id === question?.itemId);
      if (request.answer !== 'not_met' && asked && !canShow(asked.kind, request.payload.kind)) {
        throw new BadRequestException(
          `A fact of kind "${request.payload.kind}" can't show a requirement of kind "${asked.kind}"`,
        );
      }
      let factId: string | null = null;
      if (request.answer !== 'not_met') {
        // a new school is made here, so that a refused answer leaves none behind
        const containerId =
          request.newSchool === undefined
            ? (request.containerId ?? null)
            : (await this.facts.createContainer('school', request.newSchool, tx)).id;
        const source = { kind: 'gap_answer' as const, applicationId };
        ({ factId } = await this.facts.createFact(containerId, request.payload, source, tx));
      }
      await tx
        .update(gapQuestion)
        .set({ answer: request.answer, factId, answeredAt: new Date() })
        .where(eq(gapQuestion.id, questionId));
      await this.saveScore(tx, applicationId);
    });
  }

  async list(): Promise<ApplicationSummary[]> {
    const rows = await this.db.select().from(application).orderBy(desc(application.createdAt));
    const scores = await this.db
      .selectDistinctOn([strengthAssessment.applicationId], {
        applicationId: strengthAssessment.applicationId,
        score: strengthAssessment.score,
      })
      .from(strengthAssessment)
      .orderBy(strengthAssessment.applicationId, desc(strengthAssessment.number));
    const runs = await this.db
      .selectDistinctOn([workflowRun.subjectId], {
        id: workflowRun.id,
        subjectId: workflowRun.subjectId,
        status: workflowRun.status,
      })
      .from(workflowRun)
      .where(eq(workflowRun.kind, WORKFLOW))
      .orderBy(workflowRun.subjectId, desc(workflowRun.createdAt));
    return rows
      .map((row): ApplicationSummary => {
        const run = runs.find(({ subjectId }) => subjectId === row.id);
        return {
          id: row.id,
          title: row.analysis?.title ?? null,
          company: row.analysis?.company ?? null,
          createdAt: row.createdAt.toISOString(),
          score: scores.find(({ applicationId }) => applicationId === row.id)?.score ?? null,
          run: run ? { id: run.id, status: run.status } : null,
        };
      })
      .sort((a, b) => compareScores(a.score, b.score));
  }

  async get(id: string): Promise<ApplicationResponse> {
    const [row] = await this.db
      .select({
        analysis: application.analysis,
        createdAt: application.createdAt,
        text: jobPostingRevision.text,
        flags: jobPostingRevision.flags,
        url: jobPosting.url,
      })
      .from(application)
      .innerJoin(jobPostingRevision, eq(jobPostingRevision.id, application.jobPostingRevisionId))
      .innerJoin(jobPosting, eq(jobPosting.id, jobPostingRevision.jobPostingId))
      .where(eq(application.id, id));
    if (!row) {
      throw new NotFoundException(`No application ${id}`);
    }
    const history = await this.db
      .select()
      .from(strengthAssessment)
      .where(eq(strengthAssessment.applicationId, id))
      .orderBy(asc(strengthAssessment.number));
    const [run] = await this.db
      .select({ id: workflowRun.id, status: workflowRun.status })
      .from(workflowRun)
      .where(and(eq(workflowRun.kind, WORKFLOW), eq(workflowRun.subjectId, id)))
      .orderBy(desc(workflowRun.createdAt))
      .limit(1);
    const latest = history.at(-1);
    const questions = await this.questions(this.db, id);
    const isOpen = (itemId: string) =>
      latest?.items.some((item) => item.itemId === itemId && item.status === 'unknown');
    return {
      id,
      title: row.analysis?.title ?? null,
      company: row.analysis?.company ?? null,
      createdAt: row.createdAt.toISOString(),
      url: row.url,
      text: row.text,
      flags: row.flags,
      analysis: row.analysis,
      items: latest?.items ?? [],
      changedEvidence:
        row.analysis && latest
          ? await this.changedEvidence(row.analysis, latest, answersOf(questions))
          : [],
      score: latest?.score ?? null,
      history: history.map(({ number, score, source, createdAt }) => ({
        number,
        score,
        source,
        createdAt: createdAt.toISOString(),
      })),
      // a requirement that newer facts settled is no question any more
      questions: questions
        .filter(({ answer, itemId }) => answer !== null || isOpen(itemId))
        .map((question) => ({
          id: question.id,
          itemId: question.itemId,
          question: question.question,
          answer: question.answer && { answer: question.answer, factId: question.factId },
        })),
      run: run ?? null,
    };
  }

  // The requirements that only a new analysis can count again, because a fact that the comparison cited
  // for them was edited since. Nothing of this is stored, and the score stays as strict.
  private async changedEvidence(
    analysis: PostingAnalysis,
    { items, fromModel }: Pick<typeof strengthAssessment.$inferSelect, 'items' | 'fromModel'>,
    answers: readonly Answer[],
  ): Promise<string[]> {
    const holds = ({ status }: ItemAssessment) => status === 'met' || status === 'partial';
    const unknown = new Set(
      items.filter(({ status }) => status === 'unknown').map(({ itemId }) => itemId),
    );
    const claimed = fromModel.filter((said) => unknown.has(said.itemId) && holds(said));
    const cited = await this.db
      .select({ id: factRevision.id, factId: factRevision.factId })
      .from(factRevision)
      .where(
        inArray(
          factRevision.id,
          claimed.flatMap(({ evidence }) => evidence),
        ),
      );
    const approved = await this.facts.approvedFacts();
    const inUse = new Map(approved.map(({ factId, revisionId }) => [factId, revisionId]));
    // cited version of a fact to the other one in use now; a retired fact has none
    const newer = new Map(
      cited.flatMap(({ id, factId }): [string, string][] => {
        const now = inUse.get(factId);
        return now !== undefined && now !== id ? [[id, now]] : [];
      }),
    );
    const edited = claimed.filter(({ evidence }) => evidence.some((id) => newer.has(id)));
    if (edited.length === 0) {
      return [];
    }
    const skills = await this.db.select().from(skill);
    const counted = (said: ItemAssessment[]) =>
      new Set(
        settleItems(analysis, said, answers, approved, skills, new Date())
          .filter(holds)
          .map(({ itemId }) => itemId),
      );
    // as if a new analysis cited the new wording for what it cited before. What would not count even
    // then, such as too few years, is not about the wording.
    const afresh = counted(
      edited.map((said) => ({
        ...said,
        evidence: said.evidence.map((id) => newer.get(id) ?? id),
      })),
    );
    // and what counts without one needs none
    const already = counted(edited);
    return edited
      .map(({ itemId }) => itemId)
      .filter((itemId) => afresh.has(itemId) && !already.has(itemId));
  }

  private async readPosting(ctx: StepContext): Promise<PostingAnalysis> {
    const [row] = await this.db
      .select({ analysis: application.analysis, text: jobPostingRevision.text })
      .from(application)
      .innerJoin(jobPostingRevision, eq(jobPostingRevision.id, application.jobPostingRevisionId))
      .where(eq(application.id, ctx.subjectId!));
    // one without a requirement may be a failed reading, and no answer hangs on it, so it is made again
    if (row!.analysis !== null && row!.analysis.groups.length > 0) {
      return row!.analysis;
    }
    const { output } = await this.llm.run(
      postingAnalysisTask,
      { text: row!.text },
      {
        ...(await this.options(ctx)),
        // the cache holds the reading that found nothing. A retry of this step takes what it paid for from it.
        bypassCache: row!.analysis !== null && !(await this.answered(ctx.stepId)),
      },
    );
    const checked = checkQuotes(withIds(output), row!.text);
    return dedupeRequirements(checked, await this.db.select().from(skill));
  }

  // Whether a model call of this step went through, so that its answer is in the cache
  private async answered(stepId: string): Promise<boolean> {
    const [call] = await this.db
      .select({ id: aiCall.id })
      .from(aiCall)
      .where(and(eq(aiCall.jobStepId, stepId), eq(aiCall.outcome, 'succeeded')))
      .limit(1);
    return call !== undefined;
  }

  private async compareFacts(ctx: StepContext): Promise<ItemAssessment[]> {
    const { groups } = PostingAnalysis.parse(ctx.previous.posting_analysis);
    const items = groups.flatMap((group) => group.items);
    const facts = await this.facts.approvedFacts();
    if (items.length === 0 || facts.length === 0) {
      return [];
    }
    // short names, because a model copies them better than ids
    const containers = [...new Set(facts.map(({ containerId }) => containerId))];
    const input: FitInput = {
      requirements: items.map(({ kind, term, sourceQuotes }, i) => ({
        ref: `R${i + 1}`,
        kind,
        term,
        sourceQuotes,
      })),
      facts: facts.map(({ containerId, payload }, i) => ({
        ref: `F${i + 1}`,
        group: containerId === null ? null : `G${containers.indexOf(containerId) + 1}`,
        payload,
      })),
    };
    const { output } = await this.llm.run(fitAssessmentTask, input, {
      ...(await this.options(ctx)),
      // as for the posting: the cache may hold the answer that could not be used
      bypassCache:
        (await this.lastUnusable(ctx.subjectId!, items)) && !(await this.answered(ctx.stepId)),
    });
    const at = <T>(list: readonly T[], letter: string, ref: string) =>
      ref.startsWith(letter) ? list[Number(ref.slice(1)) - 1] : undefined;
    const assessed = new Map<string, ItemAssessment>();
    for (const { requirement, status, evidence, reason } of (output as AssessedFit).items) {
      const item = at(items, 'R', requirement);
      if (item && !assessed.has(item.id)) {
        assessed.set(item.id, {
          itemId: item.id,
          status,
          evidence: evidence.flatMap((ref) => at(facts, 'F', ref)?.revisionId ?? []),
          reason,
          by: 'model',
        });
      }
    }
    return [...assessed.values()];
  }

  // Whether the model left a requirement of the last comparison out, or claimed one with no fact that exists
  private async lastUnusable(applicationId: string, items: readonly Requirement[]) {
    const [latest] = await this.db
      .select({ fromModel: strengthAssessment.fromModel })
      .from(strengthAssessment)
      .where(eq(strengthAssessment.applicationId, applicationId))
      .orderBy(desc(strengthAssessment.number))
      .limit(1);
    return (
      latest !== undefined &&
      (latest.fromModel.length < items.length ||
        latest.fromModel.some(
          ({ status, evidence }) => status !== 'unknown' && evidence.length === 0,
        ))
    );
  }

  // Adds a row with the score as it is now. Without `fromModel` the last comparison is used again, and
  // nothing is added when nothing changed.
  private async saveScore(tx: Tx, applicationId: string, fromModel?: ItemAssessment[]) {
    const { analysis } = await this.lock(tx, applicationId);
    const [latest] = await tx
      .select()
      .from(strengthAssessment)
      .where(eq(strengthAssessment.applicationId, applicationId))
      .orderBy(desc(strengthAssessment.number))
      .limit(1);
    const said = fromModel ?? latest?.fromModel;
    if (analysis === null || said === undefined) {
      throw new ConflictException('This application is not analyzed yet');
    }
    const [version] = await tx
      .select()
      .from(scoringVersion)
      .orderBy(desc(scoringVersion.number))
      .limit(1);
    const answers = answersOf(await this.questions(tx, applicationId));
    const items = settleItems(
      analysis,
      said,
      answers,
      await this.facts.approvedFacts(tx),
      await tx.select().from(skill),
      new Date(),
    );
    if (
      fromModel === undefined &&
      isDeepStrictEqual(items, latest?.items) &&
      version!.id === latest?.scoringVersionId
    ) {
      return;
    }
    await tx.insert(strengthAssessment).values({
      applicationId,
      number: (latest?.number ?? 0) + 1,
      source: fromModel ? 'analysis' : 'answer',
      fromModel: said,
      items,
      score: scoreApplication(analysis, items, version!.weights),
      scoringVersionId: version!.id,
    });
    const unknown = new Set(
      items.filter(({ status }) => status === 'unknown').map(({ itemId }) => itemId),
    );
    const asked = analysis.groups
      .flatMap((group) => group.items)
      // an item without a quote may be invented, so the user is not told that the posting asks for it
      .filter(({ id, sourceQuotes }) => unknown.has(id) && sourceQuotes.length > 0)
      .map((item) => ({ applicationId, itemId: item.id, question: questionFor(item) }));
    if (asked.length > 0) {
      await tx.insert(gapQuestion).values(asked).onConflictDoNothing();
    }
  }

  // The questions in the order of the posting. An answer counts for the version of the fact that it was
  // given with: no longer once that was rejected, the fact retired or a later version approved, and not while
  // the newest version is rejected and none is in use.
  private async questions(db: Db | Tx, applicationId: string) {
    const [row] = await db
      .select({ analysis: application.analysis })
      .from(application)
      .where(eq(application.id, applicationId));
    const order = (row?.analysis?.groups ?? []).flatMap(({ items }) => items.map(({ id }) => id));
    const rows = await db
      .select()
      .from(gapQuestion)
      .leftJoin(fact, eq(fact.id, gapQuestion.factId))
      .where(eq(gapQuestion.applicationId, applicationId));
    const factIds = rows.flatMap(({ fact: shown }) => (shown ? [shown.id] : []));
    const newest = await db
      .selectDistinctOn([factRevision.factId], {
        factId: factRevision.factId,
        decision: factRevisionDecision.decision,
      })
      .from(factRevision)
      .leftJoin(factRevisionDecision, eq(factRevisionDecision.revisionId, factRevision.id))
      .where(inArray(factRevision.factId, factIds))
      .orderBy(factRevision.factId, desc(factRevision.number));
    // an answer makes its fact, so the first version is the one the user answered with
    const firsts = await db
      .select({
        id: factRevision.id,
        factId: factRevision.factId,
        decision: factRevisionDecision.decision,
      })
      .from(factRevision)
      .leftJoin(factRevisionDecision, eq(factRevisionDecision.revisionId, factRevision.id))
      .where(and(inArray(factRevision.factId, factIds), eq(factRevision.number, 1)));
    const answeredWith = new Set(firsts.map(({ id }) => id));
    const rejected = new Set(
      [...newest, ...firsts]
        .filter(({ decision }) => decision === 'rejected')
        .map(({ factId }) => factId),
    );
    return rows
      .map(({ gap_question: question, fact: shown }) => {
        const gone =
          shown !== null &&
          (shown.status === 'retired' ||
            (shown.currentRevisionId === null
              ? rejected.has(shown.id)
              : !answeredWith.has(shown.currentRevisionId)));
        return gone ? { ...question, answer: null, factId: null } : question;
      })
      .sort((a, b) => order.indexOf(a.itemId) - order.indexOf(b.itemId));
  }

  private async options(ctx: StepContext) {
    const [row] = await this.db.select({ contact: profile.contact }).from(profile);
    const redaction: ContactInfo | null = row?.contact ?? null;
    return {
      stepId: ctx.stepId,
      signal: ctx.signal,
      approvedExternalRevisionIds: ctx.approvedExternalRevisionIds,
      redaction,
    };
  }

  private async lock(tx: Tx, applicationId: string) {
    const [row] = await tx
      .select()
      .from(application)
      .where(eq(application.id, applicationId))
      .for('update');
    if (!row) {
      throw new NotFoundException(`No application ${applicationId}`);
    }
    return row;
  }
}
