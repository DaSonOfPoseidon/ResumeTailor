import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ConfirmedContact,
  ContainerKind,
  ContainerResponse,
  Decision,
  FactPayload,
  FactRevisionResponse,
  FactsResponse,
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
  createContainer = (kind: ContainerKind, name: string) =>
    firstValueFrom(this.http.post<ContainerResponse>('/api/facts/containers', { kind, name }));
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
}
