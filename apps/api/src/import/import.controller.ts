import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ImportRequest,
  type ImportResultResponse,
  MAX_UPLOAD_BYTES,
  type OpenImportsResponse,
  type RunStartedResponse,
  type UploadResponse,
} from '@resumetailor/shared';
import { parseBody } from '../common/parse-body.js';
import { ImportService } from './import.service.js';

// Every route here is behind the global AccessGuard, which runs before a file is read
@Controller()
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  @Post('uploads')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0 } }),
  )
  upload(@UploadedFile() file: { buffer: Buffer } | undefined): Promise<UploadResponse> {
    if (!file) {
      throw new BadRequestException('Choose a file');
    }
    return this.imports.upload(file.buffer);
  }

  @Get('import')
  async open(): Promise<OpenImportsResponse> {
    return { runs: await this.imports.open() };
  }

  @Get('import/:id')
  result(@Param('id', ParseUUIDPipe) id: string): Promise<ImportResultResponse> {
    return this.imports.result(id);
  }

  @Post('import')
  async start(@Body() body: unknown): Promise<RunStartedResponse> {
    const { fileId, contact, replaceContact } = parseBody(ImportRequest, body);
    return { runId: await this.imports.start(fileId, contact, replaceContact) };
  }
}
