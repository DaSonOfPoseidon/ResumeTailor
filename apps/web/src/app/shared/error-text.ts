import { HttpErrorResponse } from '@angular/common/http';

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
