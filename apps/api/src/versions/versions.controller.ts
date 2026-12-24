import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  DraftRevisionRequest,
  type FinalizeResponse,
  type VersionResponse,
  type VersionSummary,
} from '@resumetailor/shared';
import type { Response } from 'express';
import { parseBody } from '../common/parse-body.js';
import { FinalizeService } from './finalize.service.js';
import { VersionService } from './version.service.js';

// Every route here is behind the global AccessGuard. A version holds personal data, so none is cached.
@Controller()
export class VersionsController {
  constructor(
    private readonly finalizing: FinalizeService,
    private readonly versions: VersionService,
  ) {}

  @Post('drafts/:id/finalize')
  @HttpCode(200)
  finalize(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<FinalizeResponse> {
    const { expectedRevision } = parseBody(DraftRevisionRequest, body);
    return this.finalizing.finalize(id, expectedRevision);
  }

  @Get('applications/:id/versions')
  @Header('Cache-Control', 'no-store')
  list(@Param('id', ParseUUIDPipe) id: string): Promise<VersionSummary[]> {
    return this.versions.list(id);
  }

  @Get('versions/:id')
  @Header('Cache-Control', 'no-store')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<VersionResponse> {
    return this.versions.get(id);
  }

  // The headers of a download are set only once there is a file to send: a refusal is not a PDF
  @Get('versions/:id/pdf')
  async pdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const { bytes, disposition } = await this.versions.file(id);
    response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return new StreamableFile(bytes, { type: 'application/pdf', disposition });
  }
}
