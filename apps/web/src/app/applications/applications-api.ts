import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ApplicationResponse,
  ApplicationStartedResponse,
  ApplicationSummary,
  CreateApplicationRequest,
  GapAnswerRequest,
  RunStartedResponse,
} from '@resumetailor/shared';
import { firstValueFrom } from 'rxjs';

// The calls for job postings and their analysis. Types only from the shared package, as in facts-api.ts.
@Injectable({ providedIn: 'root' })
export class ApplicationsApi {
  private readonly http = inject(HttpClient);
  // an id comes from the address bar, so it stays one part of the path
  private readonly url = (id: string) => `/api/applications/${encodeURIComponent(id)}`;

  list = () => firstValueFrom(this.http.get<ApplicationSummary[]>('/api/applications'));
  create = (body: CreateApplicationRequest) =>
    firstValueFrom(this.http.post<ApplicationStartedResponse>('/api/applications', body));
  get = (id: string) => firstValueFrom(this.http.get<ApplicationResponse>(this.url(id)));
  analyze = (id: string) =>
    firstValueFrom(this.http.post<RunStartedResponse>(`${this.url(id)}/analyze`, {}));
  rescore = (id: string) => firstValueFrom(this.http.post<void>(`${this.url(id)}/score`, {}));
  answer = (questionId: string, body: GapAnswerRequest) =>
    firstValueFrom(this.http.post<void>(`/api/gap-questions/${questionId}/answer`, body));
}
