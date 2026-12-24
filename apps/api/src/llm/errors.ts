import type { AwaitingUserReason } from '@resumetailor/shared';
import {
  APICallError,
  JSONParseError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  TypeValidationError,
} from 'ai';
import { ZodError } from 'zod';

// Thrown by a step when it needs the user (budget, context, fallback approval): the workflow parks
// the run as awaiting_user and pg-boss does not retry the job. `keep` is saved with the parked step and
// given back to it as `kept` when it runs again.
export class AwaitingUserError extends Error {
  constructor(
    readonly reason: AwaitingUserReason,
    readonly keep?: unknown,
  ) {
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

// The provider sent the request on to another address. It is never followed: the next server was not checked
// to be local, would get the prompt as it is, and maybe the key.
export class RedirectRefusedError extends PermanentTaskError {
  constructor(status: number) {
    super(
      `The provider answered with a redirect (${status}), which is not followed. Use the final address as its base URL.`,
    );
    this.name = 'RedirectRefusedError';
  }
}

// A provider marked `local` leads to an address on the internet. Raised before anything is sent.
export class PublicAddressError extends PermanentTaskError {
  constructor(host: string, address: string) {
    super(`A local provider cannot use "${host}": it resolves to the public address ${address}`);
    this.name = 'PublicAddressError';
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

// Every slot of the model (`maxConcurrency`) stayed taken for as long as the caller would wait. Nothing was sent.
export class ModelBusyError extends Error {
  constructor() {
    super('The model is busy with other calls. Try again when they are done.');
    this.name = 'ModelBusyError';
  }
}

export type ErrorClass = 'transient' | 'malformed' | 'permanent';

// HTTP statuses worth retrying: request timeout, conflict, rate limit and every server error
const TRANSIENT_STATUSES = new Set([408, 409, 429]);
// The connection was never made, so nothing was sent. ETIMEDOUT is not one of these: an open connection
// can time out too.
const NEVER_CONNECTED_CODES = new Set([
  // the certificate was refused, before the request
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);
// A gateway gave up waiting (524 is Cloudflare's), but the model behind it may have answered
const TIMEOUT_STATUSES = new Set([408, 504, 524]);
const NETWORK_ERROR_CODES = new Set([
  ...NEVER_CONNECTED_CODES,
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_SOCKET',
]);

// The error's code, or that of the first error it wraps that has one of `codes`
function hasCode(error: unknown, codes: Set<string>): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (typeof code === 'string' && codes.has(code)) || hasCode(error.cause, codes);
}

const NEVER_CONNECTED = Symbol('never connected');

// Marks an error of the connect step (DNS, TCP or TLS), which comes before any request is written. Going by
// where it came from covers the failures that have no fixed code, such as the many of a TLS handshake.
export function markNeverConnected(error: Error): Error {
  return Object.assign(error, { [NEVER_CONNECTED]: true });
}

function neverConnected(error: unknown): boolean {
  return error instanceof Error && (NEVER_CONNECTED in error || neverConnected(error.cause));
}

// Whether a failed call certainly cost nothing: it never reached the provider, or the provider answered
// with an error, which carries no generation. A success status whose body could not be read is not one of
// these, nor is a call that timed out or whose connection dropped: the model may have generated by then.
export function isUnbilled(error: unknown): boolean {
  if (neverConnected(error)) {
    return true;
  }
  if (error instanceof RedirectRefusedError || error instanceof PublicAddressError) {
    return true;
  }
  if (APICallError.isInstance(error) && error.statusCode !== undefined) {
    return error.statusCode >= 400 && !TIMEOUT_STATUSES.has(error.statusCode);
  }
  return hasCode(error, NEVER_CONNECTED_CODES);
}

// A refused, dropped or unresolvable connection, however deep the error wraps it
export function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (hasCode(error, NETWORK_ERROR_CODES)) {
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
    // an empty reply, such as one that spent every output token on reasoning
    NoOutputGeneratedError.isInstance(error) ||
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
    // a success status here means the answer was cut off or unreadable
    return error.isRetryable || TRANSIENT_STATUSES.has(status) || status >= 500 || status < 300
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
