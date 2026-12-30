import { createHash } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AccomplishmentFields,
  type ConfirmedContact,
  type ContainerKind,
  type FactPayload,
  type FactSource,
  graduationOf,
  type ImportCounts,
  type ImportResultResponse,
  type OpenImportsResponse,
  Period,
  type UploadResponse,
  UNTITLED_PROJECT,
} from '@resumetailor/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db/client.js';
import { lineDecision, profile, skill } from '../db/schema/facts.js';
import { storedFile } from '../db/schema/files.js';
import { jobStep, workflowRun } from '../db/schema/workflow.js';
import { FactService } from '../facts/facts.service.js';
import { asLive, filled, lineKey, type LiveFact, liveFacts, matchesOf } from '../facts/same.js';
import { DB } from '../jobs/jobs.module.js';
import { type StepContext, WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { confirmedContacts } from '../llm/confirmed-contacts.js';
import { PermanentTaskError } from '../llm/errors.js';
import { LlmService } from '../llm/llm.module.js';
import { termIndex } from '../scoring/terms.js';
import { orNull } from '../llm/tasks/fields.js';
import { type ImportedResume, importResumeTask } from '../llm/tasks/import-resume.js';
import { detectContact, withScheme } from './contact-block.js';
import { resultOf } from './stated-result.js';
import { extractText, MIME, UnreadableFileError } from './upload.js';

const WORKFLOW = 'import';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;

type Accomplishment = ImportedResume['jobs'][number]['accomplishments'][number];

// a fact of the record, and the revision that a proposal for it may follow: none while one waits or was rejected
type Held = LiveFact & { approvedNewest: string | null };

// what a done step keeps of what its import did
const Done = z.object({
  counts: z.object({ added: z.number(), alreadyThere: z.number(), toApprove: z.number() }),
});

const periodOf = ({ start, end }: { start: string; end: string }) => ({
  start: orNull(start),
  end: orNull(end),
});

// a single date of an education is its graduation, which is where a period ends
const schoolPeriod = (period: { start: string; end: string }): Period => {
  const stated = periodOf(period);
  const graduation = graduationOf(stated);
  return graduation === null ? stated : { start: null, end: graduation };
};

// a project's dates that can't be read are not stated, and the user adds them
const projectPeriod = (period: { start: string; end: string }): Period =>
  Period.safeParse(periodOf(period)).data ?? { start: null, end: null };

// a part that doesn't fit its field, an empty one included, is left for the user
const partOf = (field: z.ZodType<string | null>, stated: string) =>
  field.safeParse(stated).data ?? null;

type LineFact = Extract<FactPayload, { kind: 'accomplishment' }>;

const accomplishmentFact = (accomplishment: Accomplishment): LineFact => {
  const { text, action, object, method, context, skills, period, results } = accomplishment;
  const dates =
    period.start === '' && period.end === '' ? undefined : Period.safeParse(periodOf(period)).data;
  return {
    kind: 'accomplishment',
    schemaVersion: 1,
    text,
    use: 'free',
    action: partOf(AccomplishmentFields.shape.action, action),
    object: partOf(AccomplishmentFields.shape.object, object),
    method: partOf(AccomplishmentFields.shape.method, method),
    context: partOf(AccomplishmentFields.shape.context, context),
    skills,
    // dates that can't be read are left out, and the line still states them
    period: dates ?? null,
    metrics: results
      .map((result) => resultOf(result, text))
      .filter((metric) => metric !== null)
      .slice(0, 20),
  };
};

// Reads an uploaded resume, and turns it into pending facts once the user confirmed their contact details
@Injectable()
export class ImportService implements OnModuleInit {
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
        name: 'import_resume',
        handler: (ctx) => this.readFacts(ctx),
        onDone: (tx, output, ctx) => this.saveFacts(tx, output, ctx),
      },
    ]);
  }

  async upload(bytes: Buffer): Promise<UploadResponse> {
    let extracted;
    try {
      extracted = await extractText(bytes);
    } catch (error) {
      if (error instanceof UnreadableFileError) {
        throw new UnprocessableEntityException(error.message);
      }
      throw error;
    }
    const { kind, text, pageCount } = extracted;
    const contact = detectContact(text);
    const [file] = await this.db
      .insert(storedFile)
      .values({
        kind: 'import_source',
        mime: MIME[kind],
        bytes,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
        pageCount,
        extraction: { text, contact },
      })
      .returning({ id: storedFile.id });
    const [saved] = await this.db.select({ contact: profile.contact }).from(profile);
    return { fileId: file!.id, text, contact, savedContact: saved?.contact ?? null };
  }

  // The imports that are not finished, so the page finds them again after it was left
  async open(): Promise<OpenImportsResponse['runs']> {
    return this.db
      .select({ id: workflowRun.id, status: workflowRun.status })
      .from(workflowRun)
      .where(and(eq(workflowRun.kind, WORKFLOW), inArray(workflowRun.status, [...OPEN])))
      .orderBy(desc(workflowRun.createdAt));
  }

  // Saves the confirmed contact details with the file, and starts the import in the same transaction. The run
  // takes them from the file: they are what is removed from the text it sends. The profile, which heads the
  // user's resumes, takes them when it has none yet or the user replaces it.
  async start(fileId: string, confirmed: ConfirmedContact, replace: boolean): Promise<string> {
    const contact = { ...confirmed, urls: confirmed.urls.map(withScheme) };
    return this.db.transaction(async (tx) => {
      const [file] = await tx
        .select({ extraction: storedFile.extraction, sha256: storedFile.sha256 })
        .from(storedFile)
        .where(and(eq(storedFile.id, fileId), eq(storedFile.kind, 'import_source')));
      if (!file?.extraction) {
        throw new NotFoundException(`No uploaded resume ${fileId}`);
      }
      // two requests for the same content come one after another, also when it was uploaded twice
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${file.sha256}, 0))`);
      const earlier = await tx
        .select({ id: workflowRun.id })
        .from(workflowRun)
        .innerJoin(storedFile, eq(storedFile.id, workflowRun.subjectId))
        .where(
          and(
            eq(workflowRun.kind, WORKFLOW),
            eq(storedFile.sha256, file.sha256),
            inArray(workflowRun.status, [...OPEN, 'succeeded']),
          ),
        )
        .limit(1);
      if (earlier.length > 0) {
        throw new ConflictException('This file is already imported or being imported');
      }
      const first = tx.insert(profile).values({ contact });
      await (replace
        ? first.onConflictDoUpdate({
            target: profile.id,
            set: { contact, updatedAt: sql`now()` },
          })
        : first.onConflictDoNothing());
      await tx
        .update(storedFile)
        .set({ extraction: { text: file.extraction.text, contact } })
        .where(eq(storedFile.id, fileId));
      return this.workflows.startRun(WORKFLOW, fileId, tx);
    });
  }

  private async readFacts(ctx: StepContext): Promise<ImportedResume> {
    const [file] = await this.db
      .select({ extraction: storedFile.extraction, sha256: storedFile.sha256 })
      .from(storedFile)
      .where(eq(storedFile.id, ctx.subjectId ?? ''));
    if (!file?.extraction) {
      throw new PermanentTaskError('The uploaded resume no longer exists');
    }
    const { text, contact } = file.extraction;
    const { output } = await this.llm.run(
      importResumeTask,
      { text },
      {
        stepId: ctx.stepId,
        signal: ctx.signal,
        approvedExternalRevisionIds: ctx.approvedExternalRevisionIds,
        redaction: await confirmedContacts(this.db, contact),
        // an answer whose facts could not be saved is in the cache too
        bypassCache: await this.failedBefore(file.sha256),
      },
    );
    return output;
  }

  // Whether an import of the same file failed, also when it was uploaded again since
  private async failedBefore(sha256: string): Promise<boolean> {
    const failed = await this.db
      .select({ id: workflowRun.id })
      .from(workflowRun)
      .innerJoin(storedFile, eq(storedFile.id, workflowRun.subjectId))
      .where(
        and(
          eq(workflowRun.kind, WORKFLOW),
          eq(workflowRun.status, 'failed'),
          eq(storedFile.sha256, sha256),
        ),
      )
      .limit(1);
    return failed.length > 0;
  }

  // What the import did, once it is done
  async result(runId: string): Promise<ImportResultResponse> {
    const [run] = await this.db
      .select({ output: jobStep.output })
      .from(workflowRun)
      .innerJoin(jobStep, eq(jobStep.workflowRunId, workflowRun.id))
      .where(and(eq(workflowRun.id, runId), eq(workflowRun.kind, WORKFLOW)));
    if (!run) {
      throw new NotFoundException(`No import ${runId}`);
    }
    return { result: Done.safeParse(run.output).data?.counts ?? null };
  }

  // Adds what the record doesn't hold yet. What this resume adds to a fact that it holds is a pending revision.
  private async saveFacts(tx: Tx, output: unknown, ctx: StepContext): Promise<void> {
    const parsed = importResumeTask.schema.safeParse(output);
    if (!parsed.success) {
      // contact details that were put back can make a text longer than a fact may be
      throw new PermanentTaskError('The facts of this resume could not be saved', parsed.error);
    }
    const resume = parsed.data;
    const counts = await this.addMissing(tx, resume, {
      kind: 'imported',
      fileId: ctx.subjectId!,
      runId: ctx.runId,
    });
    await tx
      .update(jobStep)
      .set({ output: { ...resume, counts } })
      .where(eq(jobStep.id, ctx.stepId));
  }

  private async addMissing(
    tx: Tx,
    resume: ImportedResume,
    source: FactSource,
  ): Promise<ImportCounts> {
    await this.facts.lockRecord(tx);
    const canonical = termIndex(await tx.select().from(skill));
    const { containers, facts } = await this.facts.record(tx);
    // the lines that the user dropped as doubles
    const dropped = new Set(
      (await tx.select({ id: lineDecision.droppedFactId }).from(lineDecision)).map(({ id }) => id),
    );
    // the projects that no resume named
    const untitled = new Set(
      containers
        .filter(({ kind, name }) => kind === 'project' && name === UNTITLED_PROJECT)
        .map(({ id }) => id),
    );
    // the record, and then also what this import added: two of its entries can say the same
    const record: Held[] = [
      ...liveFacts({ containers, facts }).map((fact) => ({
        ...fact,
        approvedNewest: fact.newest.status === 'approved' ? fact.newest.id : null,
      })),
      // a dropped line counts as there, so it doesn't come back, and nothing is proposed for it
      ...facts
        .filter(({ id }) => dropped.has(id))
        .map((fact) => ({ ...asLive(fact), approvedNewest: null })),
    ];
    const counts: ImportCounts = { added: 0, alreadyThere: 0, toApprove: 0 };

    const add = async (containerId: string | null, payload: FactPayload) => {
      const { factId } = await this.facts.createFact(containerId, payload, source, tx);
      record.push({
        factId,
        kind: payload.kind,
        containerId,
        payloads: [payload],
        inUse: false,
        rejected: false,
        approvedNewest: null,
      });
      counts.added += 1;
    };
    // the facts that say this already; the first of them is the one that is kept
    const held = async (payload: FactPayload): Promise<Held[]> => {
      const matches = matchesOf(payload, record, canonical);
      const [found] = matches;
      if (!found) {
        return matches;
      }
      await alreadyHeld(found, payload);
      // a later entry has to fit what this one states too, as it would in a later import: of two stints beside an
      // undated job, the second is another job
      for (const match of matches) {
        match.payloads = [...match.payloads, payload];
      }
      return matches;
    };
    // counts a fact that was there, and proposes what this import adds to it
    const alreadyHeld = async (fact: Held, payload: FactPayload) => {
      counts.alreadyThere += 1;
      const more =
        fact.approvedNewest === null ? null : filled(fact.payloads[0]!, payload, canonical);
      if (more) {
        await this.facts.proposeRevision(fact.factId, more, source, fact.approvedNewest!, tx);
        fact.approvedNewest = null;
        counts.toApprove += 1;
      }
    };
    // the lines of these places that say one of these texts
    const linesOf = (places: Set<string>, texts: Set<string>) =>
      record.filter(
        (fact) =>
          fact.containerId !== null &&
          places.has(fact.containerId) &&
          fact.payloads.some(
            (one) => one.kind === 'accomplishment' && texts.has(lineKey(one.text)),
          ),
      );
    const addUnlessHeld = async (containerId: string | null, payload: FactPayload) => {
      if ((await held(payload)).length === 0) {
        await add(containerId, payload);
      }
    };
    // The job or project that `head` is of, made with `head` if the record has none. `all` are every one that the
    // record holds of it: a line that stands in any of them is not added again.
    const containerFor = async (kind: ContainerKind, name: string, head: FactPayload) => {
      const matches = await held(head);
      if (matches.length > 0) {
        return {
          id: matches[0]!.containerId!,
          all: new Set(matches.map(({ containerId }) => containerId!)),
        };
      }
      const { id } = await this.facts.createContainer(kind, name, tx);
      await add(id, head);
      return { id, all: new Set([id]) };
    };
    const addLines = async (
      { id, all }: { id: string; all: Set<string> },
      lines: Accomplishment[],
    ) => {
      for (const payload of lines.map(accomplishmentFact)) {
        const [there] = linesOf(all, new Set([lineKey(payload.text)]));
        if (there) {
          // the parts are a reading of the words, which the record has; what else is read of them may be new
          await alreadyHeld(there, {
            ...payload,
            action: null,
            object: null,
            method: null,
            context: null,
          });
        } else {
          await add(id, payload);
        }
      }
    };

    for (const { accomplishments, ...job } of resume.jobs) {
      const place = await containerFor('job', job.employer || job.title, {
        kind: 'employment',
        schemaVersion: 1,
        ...job,
        employer: orNull(job.employer),
        title: orNull(job.title),
        location: orNull(job.location),
        period: periodOf(job.period),
      });
      await addLines(place, accomplishments);
    }
    for (const { name, period, accomplishments } of resume.projects) {
      if (name === '' && accomplishments.length === 0) {
        continue;
      }
      // without a name there is nothing that heads it, and only its lines to know it by
      let place;
      if (name === '') {
        const texts = new Set(accomplishments.map(({ text }) => lineKey(text)));
        const known = linesOf(untitled, texts).map(({ containerId }) => containerId!);
        const id =
          known[0] ?? (await this.facts.createContainer('project', UNTITLED_PROJECT, tx)).id;
        untitled.add(id);
        place = { id, all: new Set([id, ...known]) };
      } else {
        place = await containerFor('project', name, {
          kind: 'project',
          schemaVersion: 1,
          name,
          period: projectPeriod(period),
          // a link rarely survives as text, so the user adds one
          url: null,
        });
      }
      await addLines(place, accomplishments);
    }
    for (const education of resume.education) {
      await containerFor('school', education.institution || education.credential, {
        kind: 'education',
        schemaVersion: 1,
        ...education,
        institution: orNull(education.institution),
        credential: orNull(education.credential),
        field: orNull(education.field),
        period: schoolPeriod(education.period),
      });
    }
    for (const certification of resume.certifications) {
      await addUnlessHeld(null, {
        kind: 'certification',
        schemaVersion: 1,
        ...certification,
        issuer: orNull(certification.issuer),
        issued: orNull(certification.issued),
        expires: orNull(certification.expires),
      });
    }
    const skills = new Map(resume.skills.map((name) => [name.toLowerCase(), name]));
    for (const name of skills.values()) {
      await addUnlessHeld(null, {
        kind: 'skill_claim',
        schemaVersion: 1,
        skill: name,
        detail: null,
      });
    }
    for (const eligibility of resume.eligibility) {
      await addUnlessHeld(null, { kind: 'eligibility', schemaVersion: 1, ...eligibility });
    }
    return counts;
  }
}
