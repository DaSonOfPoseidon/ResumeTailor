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

// runs of blanks become one, as in the records' own lines
export const flat = (value: string) => value.replace(/\s+/g, ' ').trim();

// A text that is too long, cut at the last whole word that fits, with "…" to say so. A single word that is
// longer is cut inside, but never inside a character.
export function shortened(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const head = text.slice(0, max);
  const space = head.lastIndexOf(' ');
  return `${space > 0 ? head.slice(0, space) : head.slice(0, -1).replace(/\p{Cs}$/u, '')}…`;
}

// What the record's own field has against a value is held against the reply
export const follows = (field: z.ZodType) => (value: unknown, ctx: z.RefinementCtx) => {
  const result = field.safeParse(value);
  if (!result.success) {
    ctx.addIssue({ code: 'custom', message: result.error.issues[0]!.message });
  }
};

// A text that follows the rules of the record's own field. One that is only longer than `max` is cut first, so
// that it doesn't cost the whole reply.
export const cutLine = (field: z.ZodType, max: number) =>
  z
    .string()
    .overwrite((value) => shortened(flat(value), max))
    .superRefine(follows(field));

// The same for a text that may be empty
export const orEmpty = (field: z.ZodType, max = Infinity) =>
  z
    .string()
    .overwrite((value) => shortened(flat(value), max))
    .superRefine((value, ctx) => {
      if (value !== '') {
        follows(field)(value, ctx);
      }
    });

// Untrusted text between tags of its own, which it can't end itself. `others` are the tags of further blocks
// in the same prompt, which it can't start either. A "(" and no escape such as "\u003c" takes the place of the
// "<": the redaction runs over the finished prompt, and a letter in front of a contact detail would hide it.
export const block = (tag: string, text: string, ...others: string[]) =>
  `<${tag}>\n${text.replace(new RegExp(`<(?=[\\s/]*(?:${[tag, ...others].join('|')})\\b)`, 'gi'), '(')}\n</${tag}>`;
