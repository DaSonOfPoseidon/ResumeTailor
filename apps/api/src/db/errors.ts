import { DrizzleQueryError } from 'drizzle-orm/errors';

// What went wrong, without the statement and values that drizzle puts in its message
export function describeDatabaseError(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const { code, constraint } = cause as { code?: unknown; constraint?: unknown };
  if (typeof code === 'string') {
    return `Postgres error ${code}${typeof constraint === 'string' ? ` (${constraint})` : ''}`;
  }
  return cause instanceof Error ? cause.name : 'unknown error';
}

// `write`, so that what it throws can be logged: a failed query is named without its values, which may hold
// the text of a resume
export const withoutValues = <T>(write: Promise<T>): Promise<T> =>
  write.catch((error: unknown): never => {
    throw error instanceof DrizzleQueryError
      ? new Error(`It could not be saved: ${describeDatabaseError(error)}`)
      : error;
  });
