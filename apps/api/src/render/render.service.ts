import { Inject, Injectable } from '@nestjs/common';
import type { ResumeDocument } from '@resumetailor/shared';
import { checkExtraction, type ExtractionReport } from './extraction-check.js';
import { readCoverage } from './glyphs.js';
import { findOverflow, type Overflow } from './overflow.js';
import { RenderPool } from './render-pool.js';
import { resumeView } from './resume-view.js';
import { templateSource } from './template-sync.js';
import { compilePdf, compileSvg, type RenderTools } from './typst.js';

export const RENDER_TOOLS = Symbol('RENDER_TOOLS');

// Turns a resume document into a PDF or into preview pages, and reads the PDF back
@Injectable()
export class RenderService {
  private readonly pool = new RenderPool();

  constructor(@Inject(RENDER_TOOLS) private readonly tools: RenderTools) {}

  // A newer preview with the same `key`, such as a draft's id, cancels the older one
  async renderSvg(
    doc: ResumeDocument,
    { key }: { key?: string } = {},
  ): Promise<{ pages: string[]; pageCount: number; overflow: Overflow }> {
    // nothing is awaited before the pool is entered, so previews replace each other in the order of the calls
    const { pages, pageCount, marks } = await this.pool.run(key ?? null, async (signal) =>
      compileSvg(this.tools, await templateSource(), resumeView(doc), signal),
    );
    return { pages, pageCount, overflow: findOverflow(marks, pageCount, doc.pageTarget) };
  }

  async renderPdf(
    doc: ResumeDocument,
  ): Promise<{ bytes: Buffer; pageCount: number; overflow: Overflow }> {
    const { bytes, pageCount, marks } = await this.pool.run(null, async (signal) =>
      compilePdf(this.tools, await templateSource(), resumeView(doc), signal),
    );
    return { bytes, pageCount, overflow: findOverflow(marks, pageCount, doc.pageTarget) };
  }

  async checkExtraction(pdf: Buffer, doc: ResumeDocument): Promise<ExtractionReport> {
    return checkExtraction(pdf, doc, await readCoverage(this.tools.fonts));
  }
}
