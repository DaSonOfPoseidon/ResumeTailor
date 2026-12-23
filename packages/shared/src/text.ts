import * as z from 'zod';

// Postgres can't store NUL or an unpaired surrogate, and one line of text needs no control character
export const line = (max: number) =>
  z
    .string()
    .overwrite((value) => value.replace(/\s+/g, ' ').trim())
    .refine((value) => value.length > 0, { message: 'must not be empty' })
    .refine((value) => value.length <= max, { message: `must be at most ${max} characters` })
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value), {
      message: 'must not contain control characters',
    });
export const list = <S extends z.ZodType>(item: S, max: number) =>
  z
    .array(item)
    .refine((items) => items.length <= max, { message: `must have at most ${max} items` });
