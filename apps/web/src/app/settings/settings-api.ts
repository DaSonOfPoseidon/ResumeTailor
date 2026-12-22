import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

// The shapes of the API's JSON, as packages/shared/src/settings.ts defines them. Money is integer
// USD micros (1 USD = 1_000_000).
// the API's limits, from the same file
export const MAX_FALLBACK_MODELS = 3;
export const MAX_MODEL_TIMEOUT_MS = 30 * 60_000;
export const MAX_MALFORMED_RETRIES = 5;

export type ProviderKind =
  'anthropic' | 'openai' | 'google' | 'openrouter' | 'ollama' | 'openai_compatible';
export type Locality = 'local' | 'external';
export type StructuredOutputMode = 'native_schema' | 'tool_call' | 'prompted';

export type Provider = {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string | null;
  apiKeyEnv: string | null;
  locality: Locality;
  apiKeyPresent: boolean;
};

export type RevisionInput = {
  modelId: string;
  structuredOutputMode: StructuredOutputMode;
  supportsSystemPrompt: boolean;
  contextTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
  maxConcurrency: number;
  inputPriceMicrosPerMtok: number;
  outputPriceMicrosPerMtok: number;
  maxCostPerCallMicros: number;
  monthlyBudgetMicros: number | null;
  malformedRetries: number;
  settings: { temperature?: number; topP?: number; seed?: number };
};

export type Model = {
  id: string;
  providerId: string;
  providerName: string;
  label: string;
  status: 'active' | 'retired';
  currentRevision: (RevisionInput & { id: string }) | null;
};

export type TaskModel = {
  taskName: string;
  modelConfigId: string | null;
  fallbackModelConfigIds: string[];
};

export type TestResult =
  | { ok: true; latencyMs: number }
  | {
      ok: false;
      reason: 'unreachable' | 'auth' | 'malformed' | 'timeout' | 'other';
      message: string;
    };

export type Budget = {
  modelConfigId: string;
  label: string;
  period: string;
  limitMicros: number | null;
  spentMicros: number;
  reservedMicros: number;
  possiblyBilledCalls: number;
};

export type RunStatus = { at: string; status: 'succeeded' | 'failed'; stage: string | null } | null;
export type BackupStatus = { backup: RunStatus; verify: RunStatus; drill: RunStatus };

// The calls to /api. The XSRF header is added by HttpClient (withXsrfConfiguration in app.config).
@Injectable({ providedIn: 'root' })
export class SettingsApi {
  private readonly http = inject(HttpClient);

  providers = () => firstValueFrom(this.http.get<Provider[]>('/api/settings/providers'));
  createProvider = (body: {
    name: string;
    kind: ProviderKind;
    baseUrl: string | null;
    apiKeyEnv: string | null;
    locality: Locality;
  }) => firstValueFrom(this.http.post<Provider>('/api/settings/providers', body));

  models = () => firstValueFrom(this.http.get<Model[]>('/api/settings/models'));
  createModel = (body: { providerId: string; label: string; revision: RevisionInput }) =>
    firstValueFrom(this.http.post<Model>('/api/settings/models', body));
  addRevision = (id: string, revision: RevisionInput) =>
    firstValueFrom(this.http.post<Model>(`/api/settings/models/${id}/revisions`, revision));
  retire = (id: string) =>
    firstValueFrom(this.http.patch<Model>(`/api/settings/models/${id}/retire`, {}));
  test = (id: string) =>
    firstValueFrom(this.http.post<TestResult>(`/api/settings/models/${id}/test`, {}));

  tasks = () => firstValueFrom(this.http.get<TaskModel[]>('/api/settings/tasks'));
  setTask = (taskName: string, body: { modelConfigId: string; fallbackModelConfigIds: string[] }) =>
    firstValueFrom(this.http.put<TaskModel>(`/api/settings/tasks/${taskName}`, body));

  budgets = () => firstValueFrom(this.http.get<Budget[]>('/api/settings/budgets'));
  backupStatus = () => firstValueFrom(this.http.get<BackupStatus>('/api/backups/status'));
}

// A failed request's readable text: the API's message when it sent one, else what is known of the failure
export function errorText(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    const body = error.error as { message?: unknown; error?: unknown } | null;
    if (typeof body?.message === 'string') {
      return body.message;
    }
    if (error.status === 0) {
      return 'The server could not be reached. If you were signed out, reload the page.';
    }
    const code = typeof body?.error === 'string' ? `: ${body.error}` : '';
    return `The request failed (HTTP ${error.status}${code})`;
  }
  return error instanceof Error ? error.message : 'The request failed';
}
