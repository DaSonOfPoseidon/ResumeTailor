import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

// A body is checked against its shared schema; a failure is a 400 that says what was wrong
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException({
      message: z.prettifyError(result.error),
      issues: result.error.issues,
    });
  }
  return result.data;
}
