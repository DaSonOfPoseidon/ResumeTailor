import * as z from 'zod';
import { ContainerName, FactPayload } from './facts.js';
import { line, list } from './text.js';

export const MAX_POSTING_CHARS = 200_000;
// how many places of a posting a requirement keeps
export const MAX_SOURCE_QUOTES = 40;
export const MAX_QUOTE_CHARS = 1000;
export const MAX_TERM_CHARS = 200;
// of the job's title and the company
export const MAX_TITLE_CHARS = 200;

export const RequirementKind = z.enum([
  'skill',
  'years',
  'degree',
  'certification',
  'eligibility',
  'other',
]);
export type RequirementKind = z.infer<typeof RequirementKind>;
export const Importance = z.enum(['required', 'preferred']);
export type Importance = z.infer<typeof Importance>;
export const GroupMode = z.enum(['all_of', 'any_of']);
export type GroupMode = z.infer<typeof GroupMode>;

export const RequirementFields = z.object({
  kind: RequirementKind,
  // what is asked for, such as "TypeScript" or "Bachelor's degree in Computer Science"
  term: line(MAX_TERM_CHARS),
  importance: Importance,
  // without it, an application is not considered at all
  hard: z.boolean(),
});
export const Requirement = RequirementFields.extend({
  id: z.uuid(),
  minYears: z.number().positive().nullable(),
  // the places in the posting that say so, word for word; none for a side of a choice that has no such place
  sourceQuotes: list(line(MAX_QUOTE_CHARS), MAX_SOURCE_QUOTES),
});
export type Requirement = z.infer<typeof Requirement>;

// Where the applicant answers a requirement: a resume shows it, an application form asks it, or every
// applicant claims it and nothing asks.
export const RequirementPlace = z.enum(['resume', 'form', 'assumed']);
export type RequirementPlace = z.infer<typeof RequirementPlace>;

export const RequirementGroup = z.object({
  id: z.uuid(),
  mode: GroupMode,
  items: z.array(Requirement).min(1),
  // absent until the group is sorted. No default, so what was stored without it reads back as it was.
  sorted: z.object({ place: RequirementPlace, by: z.enum(['code', 'model', 'user']) }).optional(),
});
export type RequirementGroup = z.infer<typeof RequirementGroup>;

// what is not sorted is taken to be on the resume, where it is asked about
export const placeOf = ({ sorted }: Pick<RequirementGroup, 'sorted'>): RequirementPlace =>
  sorted?.place ?? 'resume';

// The user's own choice of where a group of requirements belongs
export const GroupPlaceRequest = z.object({ place: RequirementPlace });
export type GroupPlaceRequest = z.infer<typeof GroupPlaceRequest>;

// The user's yes or no to a requirement that an application form asks, for this application
export const FormAnswerRequest = z.object({ answer: z.boolean() });
export type FormAnswerRequest = z.infer<typeof FormAnswerRequest>;

export const PostingAnalysis = z.object({
  title: line(MAX_TITLE_CHARS).nullable(),
  company: line(MAX_TITLE_CHARS).nullable(),
  groups: z.array(RequirementGroup),
  // what the model returned with a quote that is not in the posting
  dropped: z.array(z.object({ term: z.string(), quotes: z.array(z.string()) })),
});
export type PostingAnalysis = z.infer<typeof PostingAnalysis>;

// Text in a posting that reads like instructions to an AI. `hidden` text was not visible on the page, and
// was removed.
export const PostingFlag = z.object({ quote: z.string(), hidden: z.boolean() });
export type PostingFlag = z.infer<typeof PostingFlag>;

export const CreateApplicationRequest = z.object({
  text: z
    .string()
    .refine((value) => value.trim() !== '', { message: 'must not be empty' })
    .refine((value) => value.length <= MAX_POSTING_CHARS, {
      message: `must be at most ${MAX_POSTING_CHARS} characters`,
    }),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value), {
      message: 'must not contain control characters',
    })
    .nullable()
    .default(null),
});
export type CreateApplicationRequest = z.input<typeof CreateApplicationRequest>;

// The user's answer to a requirement that their facts say nothing about. "met" and "partial" need the fact
// that shows it, which then waits for approval like any other. The fact goes into a container of the record,
// into none (null), or into a school that the record doesn't have yet and that is made along with it.
export const GapAnswerRequest = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('not_met') }),
  z
    .object({
      answer: z.enum(['met', 'partial']),
      containerId: z.uuid().nullable().optional(),
      newSchool: ContainerName.optional(),
      payload: FactPayload,
    })
    .refine(
      ({ containerId, newSchool }) => (containerId === undefined) !== (newSchool === undefined),
      { message: 'needs containerId or newSchool, and not both' },
    )
    .refine(({ newSchool, payload }) => newSchool === undefined || payload.kind === 'education', {
      message: 'a new school is only for an education fact',
    }),
]);
export type GapAnswerRequest = z.infer<typeof GapAnswerRequest>;
