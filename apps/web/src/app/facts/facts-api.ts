import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ConfirmedContact,
  CreateFactRequest,
  Decision,
  DismissGapsRequest,
  FactPayload,
  FactRevisionResponse,
  FactsResponse,
  FillFactRequest,
  Gap,
  GapsResponse,
  OpenImportsResponse,
  RunStartedResponse,
  UploadResponse,
} from '@resumetailor/shared';
import { firstValueFrom } from 'rxjs';

// The calls for uploads, the import and the facts. Types only from the shared package: its schemas would
// bring all of Zod into the page.
@Injectable({ providedIn: 'root' })
export class FactsApi {
  private readonly http = inject(HttpClient);

  upload = (file: File) => {
    const body = new FormData();
    body.append('file', file);
    return firstValueFrom(this.http.post<UploadResponse>('/api/uploads', body));
  };
  openImports = () => firstValueFrom(this.http.get<OpenImportsResponse>('/api/import'));
  startImport = (fileId: string, contact: ConfirmedContact) =>
    firstValueFrom(this.http.post<RunStartedResponse>('/api/import', { fileId, contact }));

  list = () => firstValueFrom(this.http.get<FactsResponse>('/api/facts'));
  create = (request: CreateFactRequest) =>
    firstValueFrom(this.http.post<{ factId: string; revisionId: string }>('/api/facts', request));
  history = (factId: string) =>
    firstValueFrom(this.http.get<FactRevisionResponse[]>(`/api/facts/${factId}/revisions`));
  decide = (revisionId: string, decision: Decision) =>
    firstValueFrom(
      this.http.post<void>(`/api/facts/revisions/${revisionId}/decision`, { decision }),
    );
  revise = (factId: string, basedOnRevisionId: string, payload: FactPayload) =>
    firstValueFrom(
      this.http.post<{ revisionId: string }>(`/api/facts/${factId}/revisions`, {
        basedOnRevisionId,
        payload,
      }),
    );
  retire = (factId: string) =>
    firstValueFrom(this.http.post<void>(`/api/facts/${factId}/retire`, {}));

  gaps = () => firstValueFrom(this.http.get<GapsResponse>('/api/facts/gaps'));
  findDetails = () =>
    firstValueFrom(this.http.post<RunStartedResponse>('/api/facts/gaps/find', {}));
  fill = (factId: string, request: FillFactRequest) =>
    firstValueFrom(this.http.post<{ revisionId: string }>(`/api/facts/${factId}/fill`, request));
  dismissGaps = (factId: string, gaps: Gap[]) => {
    const request: DismissGapsRequest = { gaps };
    return firstValueFrom(this.http.post<void>(`/api/facts/${factId}/gaps/dismiss`, request));
  };
}
