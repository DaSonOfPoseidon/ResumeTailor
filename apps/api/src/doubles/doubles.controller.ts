import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  DecideLinesRequest,
  type DoublesResponse,
  MergeDoublesRequest,
  type MergeDoublesResponse,
  type RunStartedResponse,
} from '@resumetailor/shared';
import { parseBody } from '../common/parse-body.js';
import { DoublesService } from './doubles.service.js';

// Every route here is behind the global AccessGuard
@Controller('facts/doubles')
export class DoublesController {
  constructor(private readonly doubles: DoublesService) {}

  @Get()
  list(): Promise<DoublesResponse> {
    return this.doubles.list();
  }

  @Post('merge')
  merge(@Body() body: unknown): Promise<MergeDoublesResponse> {
    return this.doubles.merge(parseBody(MergeDoublesRequest, body));
  }

  @Post('lines')
  @HttpCode(204)
  decideLines(@Body() body: unknown): Promise<void> {
    return this.doubles.decideLines(parseBody(DecideLinesRequest, body));
  }

  @Post('find')
  find(): Promise<RunStartedResponse> {
    return this.doubles.find();
  }
}
