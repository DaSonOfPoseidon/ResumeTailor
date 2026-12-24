import {
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { DraftPreviewResponse } from '@resumetailor/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { documentDraft } from '../db/schema/documents.js';
import { DB } from '../jobs/jobs.module.js';
import { RenderBusyError, RenderCancelledError } from '../render/render-pool.js';
import { RenderService } from '../render/render.service.js';
import { RenderError } from '../render/typst.js';

// The answer for a render that gave no pages. Nothing else of its error is passed on or logged, because an
// error can quote the document.
function failure(error: unknown) {
  if (error instanceof RenderBusyError) {
    return new ServiceUnavailableException(error.message);
  }
  if (error instanceof RenderCancelledError) {
    return new ConflictException(error.message);
  }
  return new InternalServerErrorException(
    (error instanceof RenderError ? error : new RenderError()).message,
  );
}

// The pages of a draft as they would be printed
@Injectable()
export class PreviewService {
  // the newest request of each draft that is being answered
  private readonly latest = new Map<string, symbol>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly renderer: RenderService,
  ) {}

  async preview(draftId: string): Promise<DraftPreviewResponse> {
    const request = Symbol();
    this.latest.set(draftId, request);
    try {
      const [draft] = await this.db
        .select({ revision: documentDraft.revision, document: documentDraft.document })
        .from(documentDraft)
        .where(eq(documentDraft.id, draftId));
      if (!draft) {
        throw new NotFoundException(`No draft ${draftId}`);
      }
      // The renderer replaces an older preview in the order of its calls, and the reads may end in another one.
      // Nothing is awaited between this and the call.
      if (this.latest.get(draftId) !== request) {
        throw failure(new RenderCancelledError());
      }
      const rendered = await this.renderer
        .renderSvg(draft.document, { key: draftId })
        .catch((error: unknown) => {
          throw failure(error);
        });
      return { revision: draft.revision, ...rendered };
    } finally {
      if (this.latest.get(draftId) === request) {
        this.latest.delete(draftId);
      }
    }
  }
}
