import { CUSTOM_KEY_PREFIX, KNOWN_KEY_VARS, isAllowedKeyVar } from '@resumetailor/shared';
import type { Env } from '../config/env.js';

// The value of the key variable a provider names, or undefined when it is unset or empty. The app's own
// key variables come from the validated Env; a custom RT_PROVIDER_KEY_* variable is read from
// process.env, so the strict Env schema does not have to know every provider. Any other name is refused.
export function readProviderKey(name: string, env: Env): string | undefined {
  if (!isAllowedKeyVar(name)) {
    throw new Error(
      `"${name}" is not an allowed key variable: use one of ${KNOWN_KEY_VARS.join(', ')} or a name starting with ${CUSTOM_KEY_PREFIX}`,
    );
  }
  const value = (KNOWN_KEY_VARS as readonly string[]).includes(name)
    ? (env as Record<string, unknown>)[name]
    : process.env[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}
