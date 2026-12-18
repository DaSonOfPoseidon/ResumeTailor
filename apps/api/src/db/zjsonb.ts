import { customType } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

// A jsonb column that is validated with a Zod schema on every write and every read.
// An invalid value throws a ZodError instead of reaching (or leaving) the database.
export function zjsonb<S extends z.ZodTypeAny>(name: string, schema: S) {
  return customType<{ data: z.infer<S>; driverData: string }>({
    dataType: () => 'jsonb',
    toDriver: (value) => JSON.stringify(schema.parse(value)),
    // node-postgres has already parsed the jsonb, so a string here is a JSON string value, not JSON text
    fromDriver: (value) => schema.parse(value),
  })(name);
}
