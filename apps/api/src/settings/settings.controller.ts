import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  CreateModelRequest,
  CreateProviderRequest,
  RevisionInput,
  SetTaskModelRequest,
  type BackupStatusResponse,
  type BudgetResponse,
  type ModelResponse,
  type ProviderResponse,
  type TaskModelResponse,
  type TestConnectionResult,
} from '@resumetailor/shared';
import { z } from 'zod';
import { SettingsService } from './settings.service.js';

// A body is checked against its shared schema; a failure is a 400 that says what was wrong
function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException({
      message: z.prettifyError(result.error),
      issues: result.error.issues,
    });
  }
  return result.data;
}

// Every route here is behind the global AccessGuard
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('providers')
  providers(): Promise<ProviderResponse[]> {
    return this.settings.listProviders();
  }

  @Post('providers')
  createProvider(@Body() body: unknown): Promise<ProviderResponse> {
    return this.settings.createProvider(parseBody(CreateProviderRequest, body));
  }

  @Get('models')
  models(): Promise<ModelResponse[]> {
    return this.settings.listModels();
  }

  @Post('models')
  createModel(@Body() body: unknown): Promise<ModelResponse> {
    return this.settings.createModel(parseBody(CreateModelRequest, body));
  }

  @Post('models/:id/revisions')
  addRevision(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ModelResponse> {
    return this.settings.addRevision(id, parseBody(RevisionInput, body));
  }

  @Patch('models/:id/retire')
  retire(@Param('id', ParseUUIDPipe) id: string): Promise<ModelResponse> {
    return this.settings.retireModel(id);
  }

  // Answers 200 whatever the provider did: the outcome is in the body
  @Post('models/:id/test')
  @HttpCode(200)
  test(@Param('id', ParseUUIDPipe) id: string): Promise<TestConnectionResult> {
    return this.settings.testConnection(id);
  }

  @Get('tasks')
  tasks(): Promise<TaskModelResponse[]> {
    return this.settings.listTasks();
  }

  @Get('tasks/:taskName')
  task(@Param('taskName') taskName: string): Promise<TaskModelResponse> {
    return this.settings.getTask(taskName);
  }

  @Put('tasks/:taskName')
  setTask(@Param('taskName') taskName: string, @Body() body: unknown): Promise<TaskModelResponse> {
    return this.settings.setTask(taskName, parseBody(SetTaskModelRequest, body));
  }

  @Get('budgets')
  budgets(): Promise<BudgetResponse[]> {
    return this.settings.budgets();
  }
}

// The authenticated, detailed view of the backups; /api/health stays dataless
@Controller('backups')
export class BackupsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('status')
  status(): Promise<BackupStatusResponse> {
    return this.settings.backupStatus();
  }
}
