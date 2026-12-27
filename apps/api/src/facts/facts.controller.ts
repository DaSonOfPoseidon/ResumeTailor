import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  CreateContainerRequest,
  CreateFactRequest,
  DecideRequest,
  DismissGapsRequest,
  FillFactRequest,
  ReviseFactRequest,
  type ContainerResponse,
  type FactRevisionResponse,
  type FactsResponse,
  type GapsResponse,
  type RunStartedResponse,
} from '@resumetailor/shared';
import { parseBody } from '../common/parse-body.js';
import { FactService } from './facts.service.js';
import { GapsService } from './gaps.service.js';

// Every route here is behind the global AccessGuard
@Controller('facts')
export class FactsController {
  constructor(
    private readonly facts: FactService,
    private readonly gaps: GapsService,
  ) {}

  @Get()
  list(): Promise<FactsResponse> {
    return this.facts.list();
  }

  @Post('containers')
  createContainer(@Body() body: unknown): Promise<ContainerResponse> {
    const { kind, name } = parseBody(CreateContainerRequest, body);
    return this.facts.createContainer(kind, name);
  }

  @Post()
  create(@Body() body: unknown): Promise<{ factId: string; revisionId: string }> {
    const { containerId, newContainer, payload } = parseBody(CreateFactRequest, body);
    return newContainer === undefined
      ? this.facts.createFact(containerId, payload, { kind: 'manual' })
      : this.facts.createFactInNew(newContainer, payload, { kind: 'manual' });
  }

  @Get('gaps')
  listGaps(): Promise<GapsResponse> {
    return this.gaps.list();
  }

  @Post('gaps/find')
  findDetails(): Promise<RunStartedResponse> {
    return this.gaps.find();
  }

  @Post(':id/fill')
  fill(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<{ revisionId: string }> {
    const { basedOnRevisionId, payload, dismiss } = parseBody(FillFactRequest, body);
    return this.facts.fill(id, basedOnRevisionId, payload, dismiss);
  }

  @Post(':id/gaps/dismiss')
  @HttpCode(204)
  dismissGaps(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.facts.dismissGaps(id, parseBody(DismissGapsRequest, body).gaps);
  }

  @Get(':id/revisions')
  history(@Param('id', ParseUUIDPipe) id: string): Promise<FactRevisionResponse[]> {
    return this.facts.history(id);
  }

  @Post(':id/revisions')
  revise(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<{ revisionId: string }> {
    const { payload, basedOnRevisionId } = parseBody(ReviseFactRequest, body);
    return this.facts.proposeRevision(id, payload, { kind: 'manual' }, basedOnRevisionId);
  }

  @Post(':id/retire')
  @HttpCode(204)
  retire(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.facts.retire(id);
  }

  @Post('revisions/:id/decision')
  @HttpCode(204)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<void> {
    const { decision, note } = parseBody(DecideRequest, body);
    return this.facts.decide(id, decision, note);
  }
}
