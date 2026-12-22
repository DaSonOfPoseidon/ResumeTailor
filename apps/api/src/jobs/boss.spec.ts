import {
  MAX_FALLBACK_MODELS,
  MAX_MALFORMED_RETRIES,
  MAX_MODEL_TIMEOUT_MS,
} from '@resumetailor/shared';
import { QUEUE_OPTIONS } from './boss.js';

describe('QUEUE_OPTIONS', () => {
  // an expired job is stopped and run again, and its model calls are paid for again
  it('a job outlives the slowest chain of model calls that Settings allows', () => {
    const calls = (1 + MAX_FALLBACK_MODELS) * (1 + MAX_MALFORMED_RETRIES);

    expect(QUEUE_OPTIONS.expireInSeconds * 1000).toBeGreaterThan(
      1.5 * calls * MAX_MODEL_TIMEOUT_MS,
    );
  });
});
