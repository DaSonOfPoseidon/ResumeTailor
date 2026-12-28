import * as z from 'zod';
import { ContactInfo } from './llm.js';
import { line, list } from './text.js';

// These schemas are also part of what a model is asked for. Limits are refinements, not .min() or .max(),
// because providers' structured output refuses several JSON Schema keywords; a reply that breaks a limit is
// sent back to the model like any other malformed one.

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

// An education with one date gives its graduation, whichever end of the period holds it: a resume writes
// "Dec. 2026", which was also read as the start. An import now stores it as the end.
export function graduationOf({ start, end }: Period): PartialDate | null {
  return end === 'present' || (start !== null && end !== null) ? null : (start ?? end);
}

// A number that can't be kept exactly would be written as another one, so it is refused
const Amount = z.number().refine((value) => value >= 0 && value <= Number.MAX_SAFE_INTEGER, {
  message: `must be between 0 and ${Number.MAX_SAFE_INTEGER}`,
});
const result = {
  id: z.uuid(),
  // written with its preposition, such as "in 6 months"
  period: line(100).nullable(),
};
// One measured result of an accomplishment. wordings.ts turns it into the words that may state it.
export const Metric = z.discriminatedUnion('type', [
  z.object({
    ...result,
    type: z.literal('change'),
    direction: z.enum(['increase', 'decrease']),
    // what was measured, such as "page load time"
    subject: line(200),
    by: Amount.refine((value) => value > 0, { message: 'must be above 0' }),
    // "%", "USD", "ms"
    unit: line(40).nullable(),
  }),
  z
    .object({
      ...result,
      type: z.literal('from_to'),
      subject: line(200),
      from: Amount,
      to: Amount,
      unit: line(40).nullable(),
    })
    .refine(({ from, to }) => from !== to, { message: 'must differ from "from"', path: ['to'] }),
  z.object({
    ...result,
    type: z.literal('count'),
    // the words before the number, such as "serving" or "migrated"
    lead: line(60),
    value: Amount,
    // "or more", written "100+"
    atLeast: z.boolean(),
    // as in "$50,000 in grants" or "90% test coverage"
    unit: line(40).nullable(),
    what: line(200),
  }),
]);
export type Metric = z.infer<typeof Metric>;

// A resume may leave anything out, and null says that it did
export const EmploymentFields = z.object({
  employer: line(200).nullable(),
  title: line(200).nullable(),
  location: line(200).nullable(),
  period: Period,
});
export const AccomplishmentFields = z.object({
  // the line as it was written
  text: line(1000),
  // a line that is only quoted is used word for word, or not at all
  use: z.enum(['free', 'quote_only']),
  // the parts of the line, which a sentence is built from: null is one that it doesn't state
  action: line(60).nullable(),
  object: line(200).nullable(),
  method: line(300).nullable(),
  context: line(200).nullable(),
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

// Only a web address written in full: it is stored, shown and may be put in an href. Without the "//" a browser
// reads "https:example.org" as a path of its own page, and a name or password in a link is not for showing.
export const isWebLink = (value: string) => {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
    return false;
  }
  const { username, password } = new URL(value);
  return username === '' && password === '';
};
// What heads a project in a resume, as a job's title and dates head a job
export const ProjectFields = z.object({
  name: line(200),
  period: Period,
  url: line(500)
    .refine(isWebLink, {
      message: 'the link must be a web address that starts with "http://" or "https://"',
    })
    .nullable(),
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
  ProjectFields.extend({ kind: z.literal('project'), schemaVersion: z.literal(1) }),
]);
export type FactPayload = z.infer<typeof FactPayload>;

// The date from which a fact holds, or null if none of its dates says that: the single date of an education is
// its graduation. The API and the web app both read it here, so they agree on what is in use.
export function startOf(payload: FactPayload): PartialDate | null {
  if (payload.kind === 'certification') {
    return payload.issued;
  }
  if (!('period' in payload) || (payload.kind === 'education' && graduationOf(payload.period))) {
    return null;
  }
  return payload.period?.start ?? null;
}

const NEEDED = { action: 'What you did (verb)', object: 'What it was' } as const;

// The parts that a free accomplishment still lacks, without which it can't be approved
export function missingParts(payload: FactPayload): (keyof typeof NEEDED)[] {
  if (payload.kind !== 'accomplishment' || payload.use !== 'free') {
    return [];
  }
  return (['action', 'object'] as const).filter((part) => payload[part] === null);
}

// The same in words, or null when nothing is missing
export function missingPartsText(payload: FactPayload): string | null {
  const names = missingParts(payload).map((part) => `“${NEEDED[part]}”`);
  return names.length === 0
    ? null
    : `To approve this, fill in ${names.join(' and ')}, or mark it “Quote only”.`;
}

export const FactKind = z.enum([
  'employment',
  'accomplishment',
  'skill_claim',
  'education',
  'certification',
  'eligibility',
  'project',
]);
export type FactKind = z.infer<typeof FactKind>;

export const ContainerKind = z.enum(['job', 'project', 'school']);
export type ContainerKind = z.infer<typeof ContainerKind>;
// what an import calls a project that the resume doesn't name
export const UNTITLED_PROJECT = 'Untitled project';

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

export const CreateFactRequest = z
  .object({
    containerId: z.uuid().nullable(),
    // a container that is made along with the fact, so that a refused fact leaves none behind
    newContainer: CreateContainerRequest.optional(),
    payload: FactPayload,
  })
  .refine(({ containerId, newContainer }) => containerId === null || newContainer === undefined, {
    message: 'takes "containerId" or "newContainer", not both',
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
  // what a waiting change is compared with: the version in use, or where nothing is in use, the one just before
  // the newest, unless that one was rejected. Null where no change waits.
  before: FactPayload | null;
};
export type FactsResponse = { containers: ContainerResponse[]; facts: FactResponse[] };
