import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApproveUnitRequest,
  ClearFlagRequest,
  DraftRevisionRequest,
  type DraftResponse,
} from '@resumetailor/shared';
import { parseBody } from '../common/parse-body.js';
import { TruthService } from './truth.service.js';

// Every route here is behind the global AccessGuard
@Controller('drafts/:id')
export class TruthController {
  constructor(private readonly truth: TruthService) {}

  @Post('verify')
  @HttpCode(200)
  verify(@Param('id', ParseUUIDPipe) id: string): Promise<{ runId: string }> {
    return this.truth.verify(id);
  }

  @Post('units/:unitId/approve')
  @HttpCode(200)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision } = parseBody(ApproveUnitRequest, body);
    return this.truth.approve(id, unitId, expectedRevision);
  }

  @Post('units/:unitId/clear-flag')
  @HttpCode(200)
  clear(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision, claim, claimText, factRevisionId, metricId } = parseBody(
      ClearFlagRequest,
      body,
    );
    return this.truth.clearFlag(
      id,
      unitId,
      expectedRevision,
      claim,
      claimText,
      factRevisionId,
      metricId,
    );
  }

  @Post('approve-all')
  @HttpCode(200)
  approveAll(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<DraftResponse> {
    const { expectedRevision } = parseBody(DraftRevisionRequest, body);
    return this.truth.approveAll(id, expectedRevision);
  }
}
