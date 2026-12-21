// The app reads its configuration through loadEnv(process.env); the schema lives in shared
export { loadEnv, type Env } from '@resumetailor/shared';

// Injection token for the validated environment; each module that needs it provides it, built from
// process.env
export const ENV = Symbol('ENV');
