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

// Runs `write` so that what it throws can be logged: a failed query is named without its values, which may
// hold the text of a resume
export async function withoutValues<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof DrizzleQueryError) {
      // eslint-disable-next-line preserve-caught-error -- the cause holds the values
      throw new Error(`It could not be saved: ${describeDatabaseError(error)}`);
    }
    throw error;
  }
}
