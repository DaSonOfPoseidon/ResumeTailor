import { z } from 'zod';

// Parts of the schemas that models have to follow. They use only what every provider's structured output
// takes: limits are refinements, and "not stated" is an empty string and not null, because Anthropic allows
// no more than 16 parameters with a union type.

// Turns "not stated" into the null that the app's own records use
export const orNull = (value: string): string | null => (value === '' ? null : value);

export const list = <S extends z.ZodType>(item: S, max: number) =>
  z
    .array(item)
    .refine((items) => items.length <= max, { message: `must have at most ${max} items` });

// A text that may be empty, and otherwise follows the rules of the record's own field
export const orEmpty = (field: z.ZodType) =>
  z
    .string()
    .overwrite((value) => value.replace(/\s+/g, ' ').trim())
    .superRefine((value, ctx) => {
      const result = value === '' ? undefined : field.safeParse(value);
      if (result?.success === false) {
        ctx.addIssue({ code: 'custom', message: result.error.issues[0]!.message });
      }
    });

// Untrusted text between tags of its own, which it can't end itself. `others` are the tags of further blocks
// in the same prompt, which it can't start either. A "(" and no escape such as "\u003c" takes the place of the
// "<": the redaction runs over the finished prompt, and a letter in front of a contact detail would hide it.
export const block = (tag: string, text: string, ...others: string[]) =>
  `<${tag}>\n${text.replace(new RegExp(`<(?=[\\s/]*(?:${[tag, ...others].join('|')})\\b)`, 'gi'), '(')}\n</${tag}>`;
