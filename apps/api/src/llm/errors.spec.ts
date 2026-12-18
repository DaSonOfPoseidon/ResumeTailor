import { APICallError, NoObjectGeneratedError, TypeValidationError } from 'ai';
import { z, ZodError } from 'zod';
import { classifyError } from './errors.js';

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
