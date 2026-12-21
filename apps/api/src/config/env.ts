// The app reads its configuration through loadEnv(process.env); the schema lives in shared
export { loadEnv, type Env } from '@resumetailor/shared';

// Injection token for the validated environment
export const ENV = Symbol('ENV');
