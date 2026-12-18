import type { AwaitingUserReason } from '@resumetailor/shared';
import { APICallError, JSONParseError, NoObjectGeneratedError, TypeValidationError } from 'ai';
import { ZodError } from 'zod';

// Thrown by a step when it needs the user (budget, context, fallback approval): the workflow parks
// the run as awaiting_user and pg-boss does not retry the job.
export class AwaitingUserError extends Error {
  constructor(readonly reason: AwaitingUserReason) {
    super(`Awaiting user: ${reason.kind}`);
    this.name = 'AwaitingUserError';
  }
}

// Thrown by a step for an error that retrying cannot fix: the workflow marks the run failed.
// `cause` is the original error, when there was one.
export class PermanentTaskError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PermanentTaskError';
  }
}

// A provider's API key is missing: it names no key variable, the variable is unset or empty, or the name
// is not an allowed key variable. Settings reports it as an authentication problem.
export class MissingApiKeyError extends PermanentTaskError {
  constructor(message: string) {
    super(message);
    this.name = 'MissingApiKeyError';
  }
}

// Thrown by runTask when a model kept returning output that failed validation, after every allowed
// retry. It counts as transient at the job level, so the job is retried.
export class MalformedOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedOutputError';
  }
}

export type ErrorClass = 'transient' | 'malformed' | 'permanent';

// HTTP statuses worth retrying: request timeout, conflict, rate limit and every server error
const TRANSIENT_STATUSES = new Set([408, 409, 429]);
const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

// A refused, dropped or unresolvable connection, however deep the error wraps it
export function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) {
    return true;
  }
  // fetch reports connection failures as TypeError('fetch failed') with the cause attached
  return (
    (error instanceof TypeError && error.message === 'fetch failed') ||
    (error.cause !== undefined && isNetworkError(error.cause))
  );
}

// `signal` is the caller's cancel signal: an abort that it caused is a cancel, not a timeout.
export function classifyError(error: unknown, signal?: AbortSignal): ErrorClass {
  if (signal?.aborted) {
    return 'permanent';
  }
  if (
    NoObjectGeneratedError.isInstance(error) ||
    TypeValidationError.isInstance(error) ||
    JSONParseError.isInstance(error) ||
    error instanceof ZodError
  ) {
    return 'malformed';
  }
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    if (status === undefined) {
      // no response at all: a dropped or refused connection
      return 'transient';
    }
    return error.isRetryable || TRANSIENT_STATUSES.has(status) || status >= 500
      ? 'transient'
      : 'permanent';
  }
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'transient';
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return 'permanent';
  }
  return isNetworkError(error) ? 'transient' : 'permanent';
}
