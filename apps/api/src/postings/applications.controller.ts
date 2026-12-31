import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  CreateApplicationRequest,
  FormAnswerRequest,
  GapAnswerRequest,
  GroupPlaceRequest,
  type ApplicationResponse,
  type ApplicationStartedResponse,
  type ApplicationSummary,
  type RunStartedResponse,
} from '@resumetailor/shared';
import { parseBody } from '../common/parse-body.js';
import { ParseIdPipe } from '../common/parse-id.pipe.js';
import { ApplicationsService } from './applications.service.js';

// Every route here is behind the global AccessGuard
@Controller()
export class ApplicationsController {
  constructor(private readonly applications: ApplicationsService) {}

  @Get('applications')
  list(): Promise<ApplicationSummary[]> {
    return this.applications.list();
  }

  @Post('applications')
  create(@Body() body: unknown): Promise<ApplicationStartedResponse> {
    const { text, url } = parseBody(CreateApplicationRequest, body);
    return this.applications.create(text, url);
  }

  @Get('applications/:id')
  get(@Param('id', ParseIdPipe) id: string): Promise<ApplicationResponse> {
    return this.applications.get(id);
  }

  @Post('applications/:id/analyze')
  async analyze(@Param('id', ParseIdPipe) id: string): Promise<RunStartedResponse> {
    return { runId: await this.applications.analyze(id) };
  }

  @Post('applications/:id/score')
  @HttpCode(204)
  score(@Param('id', ParseIdPipe) id: string): Promise<void> {
    return this.applications.score(id);
  }

  @Post('applications/:id/groups/:groupId/place')
  @HttpCode(204)
  place(
    @Param('id', ParseIdPipe) id: string,
    @Param('groupId', ParseIdPipe) groupId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.applications.place(id, groupId, parseBody(GroupPlaceRequest, body).place);
  }

  @Put('applications/:id/items/:itemId/form-answer')
  @HttpCode(204)
  answerForm(
    @Param('id', ParseIdPipe) id: string,
    @Param('itemId', ParseIdPipe) itemId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.applications.answerForm(id, itemId, parseBody(FormAnswerRequest, body).answer);
  }

  @Post('gap-questions/:id/answer')
  @HttpCode(204)
  answer(@Param('id', ParseIdPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.applications.answer(id, parseBody(GapAnswerRequest, body));
  }
}
