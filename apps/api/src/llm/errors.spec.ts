import {
  APICallError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  TypeValidationError,
} from 'ai';
import { z, ZodError } from 'zod';
import { classifyError, isUnbilled } from './errors.js';

const apiError = (statusCode: number | undefined, isRetryable = false) =>
  new APICallError({
    message: 'x',
    url: 'http://x',
    requestBodyValues: {},
    statusCode,
    isRetryable,
  });

describe('classifyError', () => {
  it.each([408, 409, 429, 500, 503])('treats HTTP %i as transient', (status) => {
    expect(classifyError(apiError(status))).toBe('transient');
  });

  it.each([400, 401, 403, 404])('treats HTTP %i as permanent', (status) => {
    expect(classifyError(apiError(status))).toBe('permanent');
  });

  it('treats a retryable API error and a response-less one as transient', () => {
    expect(classifyError(apiError(418, true))).toBe('transient');
    expect(classifyError(apiError(undefined))).toBe('transient');
  });

  it('treats a success status whose body could not be read as transient', () => {
    expect(classifyError(apiError(200))).toBe('transient');
  });

  it('treats an unreachable host as transient', () => {
    for (const code of ['EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']) {
      expect(classifyError(Object.assign(new Error('x'), { code }))).toBe('transient');
    }
  });

  it('treats a reply with no output at all as malformed', () => {
    expect(classifyError(new NoOutputGeneratedError())).toBe('malformed');
  });

  it('treats network errors and timeouts as transient', () => {
    expect(classifyError(new TypeError('fetch failed'))).toBe('transient');
    expect(classifyError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe(
      'transient',
    );
    expect(classifyError(new DOMException('timed out', 'TimeoutError'))).toBe('transient');
  });

  it('treats validation failures as malformed', () => {
    const zodError = new ZodError(z.string().safeParse(1).error!.issues);
    expect(classifyError(zodError)).toBe('malformed');
    expect(classifyError(new TypeValidationError({ value: 1, cause: zodError }))).toBe('malformed');
    expect(
      classifyError(
        new NoObjectGeneratedError({
          response: { id: 'r', timestamp: new Date(), modelId: 'm' },
          usage: {
            inputTokens: 1,
            inputTokenDetails: {
              noCacheTokens: 1,
              cacheReadTokens: undefined,
              cacheWriteTokens: undefined,
            },
            outputTokens: 1,
            outputTokenDetails: { textTokens: 1, reasoningTokens: undefined },
            totalTokens: 2,
          },
          finishReason: 'stop',
        }),
      ),
    ).toBe('malformed');
  });

  it('treats a cancel through the caller signal as permanent, and anything unknown as permanent', () => {
    const controller = new AbortController();
    controller.abort();
    expect(classifyError(new DOMException('aborted', 'AbortError'), controller.signal)).toBe(
      'permanent',
    );
    expect(classifyError(new DOMException('aborted', 'AbortError'))).toBe('permanent');
    expect(classifyError(new Error('boom'))).toBe('permanent');
  });
});

describe('isUnbilled', () => {
  const connect = (code: string) =>
    new APICallError({
      message: 'Cannot connect to API',
      url: 'http://x',
      requestBodyValues: {},
      cause: Object.assign(new Error('x'), { code }),
    });

  it.each([400, 401, 429, 500, 503])('an HTTP %i answer costs nothing', (status) => {
    expect(isUnbilled(apiError(status))).toBe(true);
  });

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])(
    'a call that never connected (%s) costs nothing',
    (code) => {
      expect(isUnbilled(connect(code))).toBe(true);
    },
  );

  it.each(['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID'])(
    'a certificate that was refused (%s) costs nothing',
    (code) => {
      expect(isUnbilled(connect(code))).toBe(true);
    },
  );

  it.each([408, 504, 524])('an HTTP %i timeout may have been billed', (status) => {
    expect(isUnbilled(apiError(status))).toBe(false);
  });

  // the request may have reached the provider, so the reservation is kept as spent
  it('anything that may have been sent counts as billed', () => {
    expect(isUnbilled(apiError(200))).toBe(false);
    expect(isUnbilled(apiError(undefined))).toBe(false);
    expect(isUnbilled(connect('ECONNRESET'))).toBe(false);
    expect(isUnbilled(connect('ETIMEDOUT'))).toBe(false);
    expect(isUnbilled(new DOMException('timed out', 'TimeoutError'))).toBe(false);
  });
});
