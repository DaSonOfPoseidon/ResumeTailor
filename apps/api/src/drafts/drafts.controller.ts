import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  AcceptSuggestionRequest,
  AddUnitRequest,
  DraftRevisionRequest,
  MoveUnitRequest,
  PageTargetRequest,
  SectionOrderRequest,
  UpdateUnitRequest,
  type DraftPreviewResponse,
  type DraftResponse,
  type DraftStatusResponse,
  type RunStartedResponse,
} from '@resumetailor/shared';
import { parseBody } from '../common/parse-body.js';
import { DraftService } from './draft.service.js';
import { PreviewService } from './preview.service.js';
import { TailorService } from './tailor.workflow.js';

// Every route here is behind the global AccessGuard. Each change answers with the draft as it then is.
@Controller()
export class DraftsController {
  constructor(
    private readonly drafts: DraftService,
    private readonly tailoring: TailorService,
    private readonly previews: PreviewService,
  ) {}

  @Post('applications/:id/tailor')
  async tailor(@Param('id', ParseUUIDPipe) id: string): Promise<RunStartedResponse> {
    return { runId: await this.tailoring.start(id) };
  }

  @Get('applications/:id/draft-status')
  status(@Param('id', ParseUUIDPipe) id: string): Promise<DraftStatusResponse> {
    return this.tailoring.status(id);
  }

  @Get('applications/:id/draft')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<DraftResponse> {
    return this.drafts.get(id);
  }

  @Post('applications/:id/draft')
  create(@Param('id', ParseUUIDPipe) id: string): Promise<DraftResponse> {
    return this.drafts.create(id);
  }

  // it holds personal data
  @Get('drafts/:id/preview')
  @Header('Cache-Control', 'no-store')
  preview(@Param('id', ParseUUIDPipe) id: string): Promise<DraftPreviewResponse> {
    return this.previews.preview(id);
  }

  @Patch('drafts/:id/units/:unitId')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision, ...content } = parseBody(UpdateUnitRequest, body);
    return this.drafts.updateUnit(id, unitId, expectedRevision, content);
  }

  @Post('drafts/:id/entries/:entryId/remove')
  @HttpCode(200)
  removeEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision } = parseBody(DraftRevisionRequest, body);
    return this.drafts.removeEntry(id, entryId, expectedRevision);
  }

  @Post('drafts/:id/entries/:entryId/restore')
  @HttpCode(200)
  restoreEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision } = parseBody(DraftRevisionRequest, body);
    return this.drafts.restoreEntry(id, entryId, expectedRevision);
  }

  @Post('drafts/:id/entries/:entryId/units')
  add(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision, ...unit } = parseBody(AddUnitRequest, body);
    return this.drafts.addUnit(id, entryId, expectedRevision, unit);
  }

  @Post('drafts/:id/units/:unitId/remove')
  @HttpCode(200)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision } = parseBody(DraftRevisionRequest, body);
    return this.drafts.removeUnit(id, unitId, expectedRevision);
  }

  @Post('drafts/:id/units/:unitId/move')
  @HttpCode(200)
  move(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision, position } = parseBody(MoveUnitRequest, body);
    return this.drafts.moveUnit(id, unitId, expectedRevision, position);
  }

  @Put('drafts/:id/section-order')
  order(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<DraftResponse> {
    const { expectedRevision, sectionIds } = parseBody(SectionOrderRequest, body);
    return this.drafts.setSectionOrder(id, expectedRevision, sectionIds);
  }

  @Put('drafts/:id/page-target')
  pageTarget(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision, pageTarget } = parseBody(PageTargetRequest, body);
    return this.drafts.setPageTarget(id, expectedRevision, pageTarget);
  }

  @Post('drafts/:id/refresh-headings')
  @HttpCode(200)
  refresh(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<DraftResponse> {
    const { expectedRevision } = parseBody(DraftRevisionRequest, body);
    return this.drafts.refreshHeadings(id, expectedRevision);
  }

  @Post('draft-suggestions/:id/accept')
  @HttpCode(200)
  accept(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<DraftResponse> {
    const { expectedRevision } = parseBody(AcceptSuggestionRequest, body);
    return this.drafts.acceptSuggestion(id, expectedRevision);
  }

  @Post('draft-suggestions/:id/discard')
  @HttpCode(200)
  discard(@Param('id', ParseUUIDPipe) id: string): Promise<DraftResponse> {
    return this.drafts.discardSuggestion(id);
  }
}
