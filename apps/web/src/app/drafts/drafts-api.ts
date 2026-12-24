import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AddUnitRequest,
  ClearFlagRequest,
  DraftPreviewResponse,
  DraftResponse,
  DraftStatusResponse,
  FinalizeResponse,
  RunStartedResponse,
  UpdateUnitRequest,
} from '@resumetailor/shared';
import { firstValueFrom } from 'rxjs';

// The calls for drafts. Types only from the shared package, as in facts-api.ts.
@Injectable({ providedIn: 'root' })
export class DraftsApi {
  private readonly http = inject(HttpClient);
  // an id of an application comes from the address bar, so it stays one part of the path
  private readonly of = (applicationId: string) =>
    `/api/applications/${encodeURIComponent(applicationId)}`;

  private post = <T = DraftResponse>(path: string, body: object = {}) =>
    firstValueFrom(this.http.post<T>(`/api/${path}`, body));
  private put = (path: string, body: object) =>
    firstValueFrom(this.http.put<DraftResponse>(`/api/${path}`, body));

  status = (applicationId: string) =>
    firstValueFrom(this.http.get<DraftStatusResponse>(`${this.of(applicationId)}/draft-status`));
  draft = (applicationId: string) =>
    firstValueFrom(this.http.get<DraftResponse>(`${this.of(applicationId)}/draft`));
  tailor = (applicationId: string) =>
    firstValueFrom(this.http.post<RunStartedResponse>(`${this.of(applicationId)}/tailor`, {}));
  preview = (id: string) =>
    firstValueFrom(this.http.get<DraftPreviewResponse>(`/api/drafts/${id}/preview`));

  updateUnit = (id: string, unitId: string, body: UpdateUnitRequest) =>
    firstValueFrom(this.http.patch<DraftResponse>(`/api/drafts/${id}/units/${unitId}`, body));
  addUnit = (id: string, entryId: string, body: AddUnitRequest) =>
    this.post(`drafts/${id}/entries/${entryId}/units`, body);
  removeUnit = (id: string, unitId: string, expectedRevision: number) =>
    this.post(`drafts/${id}/units/${unitId}/remove`, { expectedRevision });
  moveUnit = (id: string, unitId: string, expectedRevision: number, position: number) =>
    this.post(`drafts/${id}/units/${unitId}/move`, { expectedRevision, position });
  removeEntry = (id: string, entryId: string, expectedRevision: number) =>
    this.post(`drafts/${id}/entries/${entryId}/remove`, { expectedRevision });
  restoreEntry = (id: string, entryId: string, expectedRevision: number) =>
    this.post(`drafts/${id}/entries/${entryId}/restore`, { expectedRevision });
  setSectionOrder = (id: string, expectedRevision: number, sectionIds: string[]) =>
    this.put(`drafts/${id}/section-order`, { expectedRevision, sectionIds });
  setPageTarget = (id: string, expectedRevision: number, pageTarget: 1 | 2) =>
    this.put(`drafts/${id}/page-target`, { expectedRevision, pageTarget });
  refreshHeadings = (id: string, expectedRevision: number) =>
    this.post(`drafts/${id}/refresh-headings`, { expectedRevision });
  accept = (suggestionId: string, expectedRevision: number) =>
    this.post(`draft-suggestions/${suggestionId}/accept`, { expectedRevision });
  discard = (suggestionId: string) => this.post(`draft-suggestions/${suggestionId}/discard`);

  finalize = (id: string, expectedRevision: number) =>
    this.post<FinalizeResponse>(`drafts/${id}/finalize`, { expectedRevision });
  verify = (id: string) => this.post<RunStartedResponse>(`drafts/${id}/verify`);
  approve = (id: string, unitId: string, expectedRevision: number) =>
    this.post(`drafts/${id}/units/${unitId}/approve`, { expectedRevision });
  approveAll = (id: string, expectedRevision: number) =>
    this.post(`drafts/${id}/approve-all`, { expectedRevision });
  clearFlag = (id: string, unitId: string, body: ClearFlagRequest) =>
    this.post(`drafts/${id}/units/${unitId}/clear-flag`, body);
}
