import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DraftPreviewResponse } from '@resumetailor/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { documentDraft } from '../db/schema/documents.js';
import { DB } from '../jobs/jobs.module.js';
import { renderFailure } from '../render/failure.js';
import { RenderCancelledError } from '../render/render-pool.js';
import { RenderService } from '../render/render.service.js';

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
        throw renderFailure(new RenderCancelledError());
      }
      const rendered = await this.renderer
        .renderSvg(draft.document, { key: draftId })
        .catch((error: unknown) => {
          throw renderFailure(error);
        });
      return { revision: draft.revision, ...rendered };
    } finally {
      if (this.latest.get(draftId) === request) {
        this.latest.delete(draftId);
      }
    }
  }
}
