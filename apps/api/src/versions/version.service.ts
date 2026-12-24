import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { VersionEvidence, VersionResponse, VersionSummary } from '@resumetailor/shared';
import { desc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { storedFile } from '../db/schema/files.js';
import { application } from '../db/schema/postings.js';
import { documentVersion } from '../db/schema/versions.js';
import { FactService } from '../facts/facts.service.js';
import { DB } from '../jobs/jobs.module.js';
import { disposition } from './file-name.js';

const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

// Whether a fact that a version rests on is no longer the approved one in use. Worked out on every read:
// nothing of a version is ever written again.
function changed({ entries, units }: VersionEvidence, inUse: Set<string>): boolean {
  return [...entries, ...units].some(({ facts }) =>
    facts.some(({ revisionId }) => !inUse.has(revisionId)),
  );
}

// The finalized versions, as they are read
@Injectable()
export class VersionService {
  private readonly logger = new Logger(VersionService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly facts: FactService,
  ) {}

  // the newest first
  list(applicationId: string): Promise<VersionSummary[]> {
    return this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ id: application.id })
        .from(application)
        .where(eq(application.id, applicationId));
      if (!found) {
        throw new NotFoundException(`No application ${applicationId}`);
      }
      const rows = await tx
        .select({
          id: documentVersion.id,
          number: documentVersion.number,
          createdAt: documentVersion.createdAt,
          draftRevision: documentVersion.draftRevision,
          evidence: documentVersion.evidence,
          pageCount: storedFile.pageCount,
        })
        .from(documentVersion)
        .innerJoin(storedFile, eq(storedFile.id, documentVersion.fileId))
        .where(eq(documentVersion.applicationId, applicationId))
        .orderBy(desc(documentVersion.number));
      const inUse = await this.inUse(tx);
      return rows.map(({ id, number, createdAt, draftRevision, evidence, pageCount }) => ({
        id,
        number,
        createdAt: createdAt.toISOString(),
        pageCount: pageCount!,
        draftRevision,
        factsChanged: changed(evidence, inUse),
      }));
    }, SNAPSHOT);
  }

  get(id: string): Promise<VersionResponse> {
    return this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({
          id: documentVersion.id,
          applicationId: documentVersion.applicationId,
          number: documentVersion.number,
          draftRevision: documentVersion.draftRevision,
          document: documentVersion.document,
          evidence: documentVersion.evidence,
          postingRevisionId: documentVersion.jobPostingRevisionId,
          postingTextSha256: documentVersion.postingTextSha256,
          analysis: documentVersion.analysis,
          score: documentVersion.score,
          scoringVersionId: documentVersion.scoringVersionId,
          templateVersionId: documentVersion.templateVersionId,
          rendererVersion: documentVersion.rendererVersion,
          validation: documentVersion.validation,
          models: documentVersion.models,
          createdAt: documentVersion.createdAt,
          pageCount: storedFile.pageCount,
        })
        .from(documentVersion)
        .innerJoin(storedFile, eq(storedFile.id, documentVersion.fileId))
        .where(eq(documentVersion.id, id));
      if (!found) {
        throw new NotFoundException(`No version ${id}`);
      }
      const { createdAt, pageCount, ...version } = found;
      return {
        ...version,
        createdAt: createdAt.toISOString(),
        pageCount: pageCount!,
        factsChanged: changed(version.evidence, await this.inUse(tx)),
      };
    }, SNAPSHOT);
  }

  // The stored file, byte for byte. It is checked on every read: what was damaged is not sent.
  async file(id: string): Promise<{ bytes: Buffer; disposition: string }> {
    const [found] = await this.db
      .select({
        document: documentVersion.document,
        bytes: storedFile.bytes,
        sha256: storedFile.sha256,
      })
      .from(documentVersion)
      .innerJoin(storedFile, eq(storedFile.id, documentVersion.fileId))
      .where(eq(documentVersion.id, id));
    if (!found) {
      throw new NotFoundException(`No version ${id}`);
    }
    if (createHash('sha256').update(found.bytes).digest('hex') !== found.sha256) {
      this.logger.error(`The file of version ${id} does not have its checksum`);
      throw new InternalServerErrorException(
        'The stored file is damaged, so it was not sent. Restore it from a backup.',
      );
    }
    return { bytes: found.bytes, disposition: disposition(found.document.header.name) };
  }

  private async inUse(tx: Tx): Promise<Set<string>> {
    return new Set((await this.facts.approvedFacts(tx)).map(({ revisionId }) => revisionId));
  }
}
