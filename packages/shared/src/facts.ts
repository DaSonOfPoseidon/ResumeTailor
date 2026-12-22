import { z } from 'zod';
import { ContactInfo } from './llm.js';

// These schemas are also part of what a model is asked for. Limits are refinements, not .min() or .max(),
// because providers' structured output refuses several JSON Schema keywords; a reply that breaks a limit is
// sent back to the model like any other malformed one.

// Postgres can't store NUL or an unpaired surrogate, and one line of text needs no control character
const line = (max: number) =>
  z
    .string()
    .overwrite((value) => value.replace(/\s+/g, ' ').trim())
    .refine((value) => value.length > 0, { message: 'must not be empty' })
    .refine((value) => value.length <= max, { message: `must be at most ${max} characters` })
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value), {
      message: 'must not contain control characters',
    });
const list = <S extends z.ZodType>(item: S, max: number) =>
  z
    .array(item)
    .refine((items) => items.length <= max, { message: `must have at most ${max} items` });

// As exact as the source: a resume that gives only a year must not get an invented month
export const PartialDate = z
  .string()
  .refine((value) => /^(19|20)\d{2}(-(0[1-9]|1[0-2]))?$/.test(value), {
    message: 'must be YYYY or YYYY-MM',
  });
export type PartialDate = z.infer<typeof PartialDate>;

// null means "not stated"; something that still goes on ends at "present"
export const Period = z
  .object({
    start: PartialDate.nullable(),
    end: z
      .string()
      .refine((value) => value === 'present' || PartialDate.safeParse(value).success, {
        message: 'must be YYYY, YYYY-MM or "present"',
      })
      .nullable(),
  })
  .refine(
    ({ start, end }) => {
      if (start === null || end === null || end === 'present') {
        return true;
      }
      // "2020-05" to "2020" can be true, so only as much as both dates give is compared
      const length = Math.min(start.length, end.length);
      return start.slice(0, length) <= end.slice(0, length);
    },
    { message: 'must not end before it starts' },
  );
export type Period = z.infer<typeof Period>;

export const MetricFields = z.object({
  value: z.number(),
  // "%", "USD", "ms", "users"
  unit: line(40).nullable(),
  direction: z.enum(['increase', 'decrease', 'absolute']),
  // what was measured, such as "page load time"
  subject: line(200).nullable(),
  period: line(100).nullable(),
  scope: line(200).nullable(),
});
export const Metric = MetricFields.extend({ id: z.uuid() });
export type Metric = z.infer<typeof Metric>;

// A resume may leave anything out, and null says that it did
export const EmploymentFields = z.object({
  employer: line(200).nullable(),
  title: line(200).nullable(),
  location: line(200).nullable(),
  period: Period,
});
export const AccomplishmentFields = z.object({
  text: line(1000),
  skills: list(line(100), 40),
  period: Period.nullable(),
});
export const SkillClaimFields = z.object({ skill: line(100), detail: line(500).nullable() });
export const EducationFields = z.object({
  institution: line(200).nullable(),
  credential: line(200).nullable(),
  field: line(200).nullable(),
  period: Period,
});
export const CertificationFields = z.object({
  name: line(200),
  issuer: line(200).nullable(),
  issued: PartialDate.nullable(),
  expires: PartialDate.nullable(),
});
export const EligibilityFields = z.object({
  topic: z.enum(['work_authorization', 'clearance', 'location', 'relocation', 'travel']),
  statement: line(500),
});

const uniqueIds = (metrics: Metric[]) =>
  new Set(metrics.map(({ id }) => id)).size === metrics.length;

// ...but not everything that says what the fact is about
export const namesJob = (job: { employer: string | null; title: string | null }) =>
  Boolean(job.employer ?? job.title);
export const namesSchool = (school: { institution: string | null; credential: string | null }) =>
  Boolean(school.institution ?? school.credential);

export const FactPayload = z.discriminatedUnion('kind', [
  EmploymentFields.extend({ kind: z.literal('employment'), schemaVersion: z.literal(1) }).refine(
    namesJob,
    { message: 'needs an employer or a title' },
  ),
  AccomplishmentFields.extend({
    kind: z.literal('accomplishment'),
    schemaVersion: z.literal(1),
    // units refer to a metric by its id
    metrics: list(Metric, 20).refine(uniqueIds, { message: 'two metrics have the same id' }),
  }),
  SkillClaimFields.extend({ kind: z.literal('skill_claim'), schemaVersion: z.literal(1) }),
  EducationFields.extend({ kind: z.literal('education'), schemaVersion: z.literal(1) }).refine(
    namesSchool,
    { message: 'needs an institution or a credential' },
  ),
  CertificationFields.extend({ kind: z.literal('certification'), schemaVersion: z.literal(1) }),
  EligibilityFields.extend({ kind: z.literal('eligibility'), schemaVersion: z.literal(1) }),
]);
export type FactPayload = z.infer<typeof FactPayload>;

export const FactKind = z.enum([
  'employment',
  'accomplishment',
  'skill_claim',
  'education',
  'certification',
  'eligibility',
]);
export type FactKind = z.infer<typeof FactKind>;

export const ContainerKind = z.enum(['job', 'project', 'school']);
export type ContainerKind = z.infer<typeof ContainerKind>;

export const FactSource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('imported'), fileId: z.uuid(), runId: z.uuid() }),
  z.object({ kind: z.literal('gap_answer'), applicationId: z.uuid() }),
  z.object({ kind: z.literal('manual') }),
]);
export type FactSource = z.infer<typeof FactSource>;

export const Decision = z.enum(['approved', 'rejected']);
export type Decision = z.infer<typeof Decision>;

// What the user confirmed as their contact details. The name is required: without it, it couldn't be taken
// out of the text that an external model gets.
export const ConfirmedContact = ContactInfo.extend({
  name: line(200),
  emails: list(line(320), 10),
  phones: list(line(50), 10),
  addressLines: list(line(200), 10),
  urls: list(line(500), 20),
});
export type ConfirmedContact = z.infer<typeof ConfirmedContact>;

export const ContainerName = line(200);
export const CreateContainerRequest = z.object({ kind: ContainerKind, name: ContainerName });
export type CreateContainerRequest = z.infer<typeof CreateContainerRequest>;

export const CreateFactRequest = z.object({
  containerId: z.uuid().nullable(),
  payload: FactPayload,
});
export type CreateFactRequest = z.infer<typeof CreateFactRequest>;

export const ReviseFactRequest = z.object({
  // the newest revision the user saw, so an edit never replaces one they didn't
  basedOnRevisionId: z.uuid(),
  payload: FactPayload,
});
export type ReviseFactRequest = z.infer<typeof ReviseFactRequest>;

export const DecideRequest = z.object({
  decision: Decision,
  note: line(1000).nullable().default(null),
});
export type DecideRequest = z.input<typeof DecideRequest>;

export type ContainerResponse = { id: string; kind: ContainerKind; name: string };
// Only a fact's newest revision can be decided; an undecided one that got a successor is superseded
export type RevisionStatus = 'pending' | 'approved' | 'rejected' | 'superseded';
export type FactRevisionResponse = {
  id: string;
  number: number;
  payload: FactPayload;
  source: FactSource;
  status: RevisionStatus;
  note: string | null;
  createdAt: string;
};
export type FactResponse = {
  id: string;
  kind: FactKind;
  containerId: string | null;
  status: 'active' | 'retired';
  // the approved revision in use, if there is one
  current: FactRevisionResponse | null;
  newest: FactRevisionResponse;
};
export type FactsResponse = { containers: ContainerResponse[]; facts: FactResponse[] };
