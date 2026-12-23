import { createHash, randomUUID } from 'node:crypto';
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
  type FactPayload,
  type FactSource,
  Metric,
  type OpenImportsResponse,
  type UploadResponse,
} from '@resumetailor/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db, Tx } from '../db/client.js';
import { profile } from '../db/schema/facts.js';
import { storedFile } from '../db/schema/files.js';
import { workflowRun } from '../db/schema/workflow.js';
import { FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { type StepContext, WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { PermanentTaskError } from '../llm/errors.js';
import { LlmService } from '../llm/llm.module.js';
import { orNull } from '../llm/tasks/fields.js';
import {
  type ImportedResume,
  importResumeTask,
  type StatedResult,
} from '../llm/tasks/import-resume.js';
import { detectContact } from './contact-block.js';
import { extractText, MIME, UnreadableFileError } from './upload.js';

const WORKFLOW = 'import';
const OPEN = ['queued', 'running', 'awaiting_user'] as const;

type Accomplishment = ImportedResume['jobs'][number]['accomplishments'][number];

const periodOf = ({ start, end }: { start: string; end: string }) => ({
  start: orNull(start),
  end: orNull(end),
});

// a number only in digits, with or without a comma at each thousand
const NUMBER = /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
const numberOf = (text: string) =>
  NUMBER.test(text.trim()) ? Number(text.replaceAll(',', '')) : undefined;

const fold = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

// whether each stated field is empty, or only says again what is kept
const noOtherWords = (stated: string[], kept: string[]) =>
  stated.every((text) => fold(text) === '' || kept.some((words) => fold(words) === fold(text)));
const noOtherNumbers = (stated: string[], kept: number[]) =>
  stated.every((text) => text.trim() === '' || kept.includes(numberOf(text)!));

// Whether a result states something that its kind doesn't keep, and that changes what the rest says
function saysMore(stated: StatedResult, kept: Metric): boolean {
  if (kept.type === 'count') {
    // a count has no direction: its lead-in says what happened
    return (
      !noOtherWords([stated.subject], [kept.lead, kept.what]) ||
      !noOtherNumbers([stated.by, stated.from, stated.to], [kept.value])
    );
  }
  // words before the number, such as "up to", or about what was counted
  if (!noOtherWords([stated.lead, stated.what], [kept.subject])) {
    return true;
  }
  if (kept.type === 'change') {
    // the amount may then be the value that it went to
    return !noOtherNumbers([stated.from, stated.to, stated.value], [kept.by]);
  }
  // a direction that the two values don't show. An amount beside a range leaves the range as it is.
  const shown = kept.to < kept.from ? 'decrease' : 'increase';
  return !['', shown].includes(stated.direction.trim());
}

// The result a fact keeps, or null when what was stated can't be placed: nothing is guessed
function resultOf(stated: StatedResult): Metric | null {
  const { by, from, to, value, unit, period } = stated;
  const parsed = Metric.safeParse({
    ...stated,
    id: randomUUID(),
    by: numberOf(by),
    from: numberOf(from),
    to: numberOf(to),
    value: numberOf(value),
    unit: unit.trim() === '' ? null : unit,
    period: period.trim() === '' ? null : period,
  });
  return parsed.success && !saysMore(stated, parsed.data) ? parsed.data : null;
}

// a part that doesn't fit its field, an empty one included, is left for the user
const partOf = (field: z.ZodType<string | null>, stated: string) =>
  field.safeParse(stated).data ?? null;

const accomplishmentFact = (accomplishment: Accomplishment): FactPayload => {
  const { text, action, object, method, context, skills, period, results } = accomplishment;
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
    period: period.start === '' && period.end === '' ? null : periodOf(period),
    metrics: results
      .map(resultOf)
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
    return { fileId: file!.id, text, contact };
  }

  // The imports that are not finished, so the page finds them again after it was left
  async open(): Promise<OpenImportsResponse['runs']> {
    return this.db
      .select({ id: workflowRun.id, status: workflowRun.status })
      .from(workflowRun)
      .where(and(eq(workflowRun.kind, WORKFLOW), inArray(workflowRun.status, [...OPEN])))
      .orderBy(desc(workflowRun.createdAt));
  }

  // Saves the confirmed contact details, in the profile and with the file, and starts the import in the same
  // transaction. The run takes them from the file: they are what is removed from the text it sends.
  async start(fileId: string, contact: ConfirmedContact): Promise<string> {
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
      await tx
        .insert(profile)
        .values({ contact })
        .onConflictDoUpdate({ target: profile.id, set: { contact, updatedAt: sql`now()` } });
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
        redaction: contact,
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

  private async saveFacts(tx: Tx, output: unknown, ctx: StepContext): Promise<void> {
    const parsed = importResumeTask.schema.safeParse(output);
    if (!parsed.success) {
      // contact details that were put back can make a text longer than a fact may be
      throw new PermanentTaskError('The facts of this resume could not be saved', parsed.error);
    }
    const resume = parsed.data;
    const source: FactSource = { kind: 'imported', fileId: ctx.subjectId!, runId: ctx.runId };
    const add = (containerId: string | null, payload: FactPayload) =>
      this.facts.createFact(containerId, payload, source, tx);

    for (const { accomplishments, ...job } of resume.jobs) {
      const { id } = await this.facts.createContainer('job', job.employer || job.title, tx);
      await add(id, {
        kind: 'employment',
        schemaVersion: 1,
        ...job,
        employer: orNull(job.employer),
        title: orNull(job.title),
        location: orNull(job.location),
        period: periodOf(job.period),
      });
      for (const accomplishment of accomplishments) {
        await add(id, accomplishmentFact(accomplishment));
      }
    }
    for (const { name, accomplishments } of resume.projects) {
      if (accomplishments.length === 0) {
        continue;
      }
      const { id } = await this.facts.createContainer('project', name || 'Untitled project', tx);
      for (const accomplishment of accomplishments) {
        await add(id, accomplishmentFact(accomplishment));
      }
    }
    for (const education of resume.education) {
      const { id } = await this.facts.createContainer(
        'school',
        education.institution || education.credential,
        tx,
      );
      await add(id, {
        kind: 'education',
        schemaVersion: 1,
        ...education,
        institution: orNull(education.institution),
        credential: orNull(education.credential),
        field: orNull(education.field),
        period: periodOf(education.period),
      });
    }
    for (const certification of resume.certifications) {
      await add(null, {
        kind: 'certification',
        schemaVersion: 1,
        ...certification,
        issuer: orNull(certification.issuer),
        issued: orNull(certification.issued),
        expires: orNull(certification.expires),
      });
    }
    const skills = new Map(resume.skills.map((skill) => [skill.toLowerCase(), skill]));
    for (const skill of skills.values()) {
      await add(null, { kind: 'skill_claim', schemaVersion: 1, skill, detail: null });
    }
    for (const eligibility of resume.eligibility) {
      await add(null, { kind: 'eligibility', schemaVersion: 1, ...eligibility });
    }
  }
}
