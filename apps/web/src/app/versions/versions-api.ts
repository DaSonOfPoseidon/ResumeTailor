import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { VersionSummary } from '@resumetailor/shared';
import { firstValueFrom } from 'rxjs';

// the name that the server gives the file: the full one, or the plain one for what reads ASCII only
function fileName(disposition: string): string {
  const full = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
  return full
    ? decodeURIComponent(full)
    : (/filename="([^"]+)"/.exec(disposition)?.[1] ?? 'Resume.pdf');
}

// A request for a file gets its error as a file too: read, it says why, as any other error does
async function readable(error: unknown): Promise<unknown> {
  if (!(error instanceof HttpErrorResponse && error.error instanceof Blob)) {
    return error;
  }
  let body: unknown = null;
  try {
    body = JSON.parse(await error.error.text());
  } catch {
    // not from the API, such as the page of a proxy
  }
  const { status, statusText } = error;
  return new HttpErrorResponse({ error: body, status, statusText });
}

// The calls for the finalized versions. Types only from the shared package, as in facts-api.ts.
@Injectable({ providedIn: 'root' })
export class VersionsApi {
  private readonly http = inject(HttpClient);

  list = (applicationId: string) =>
    firstValueFrom(
      this.http.get<VersionSummary[]>(
        `/api/applications/${encodeURIComponent(applicationId)}/versions`,
      ),
    );

  // fetched, not linked to: a link can't say why it failed, and may save the error as the file
  pdf = async (id: string): Promise<{ file: Blob; name: string }> => {
    try {
      const { body, headers } = await firstValueFrom(
        this.http.get(`/api/versions/${id}/pdf`, { responseType: 'blob', observe: 'response' }),
      );
      return { file: body!, name: fileName(headers.get('content-disposition') ?? '') };
    } catch (error) {
      throw await readable(error);
    }
  };
}
