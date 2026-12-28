import {
  type ContainerKind,
  type ContainerResponse,
  type FactKind,
  type FactPayload,
  type FactResponse,
  type FactsResponse,
  UNTITLED_PROJECT,
} from '@resumetailor/shared';
import { factText, periodText, studyText } from './fact-text';

// The kinds of fact, as the forms that make one ask for them
export const KIND_NAMES: Record<FactKind, string> = {
  accomplishment: 'Something I achieved',
  skill_claim: 'A skill',
  employment: 'A job and its dates',
  education: 'A degree or course',
  certification: 'A certification',
  eligibility: 'Work eligibility',
  project: 'A project and its dates',
};

// An empty fact for the form
export function emptyFact(kind: FactKind): FactPayload {
  const schemaVersion = 1;
  switch (kind) {
    case 'employment':
      return {
        kind,
        schemaVersion,
        employer: null,
        title: null,
        location: null,
        period: { start: null, end: null },
      };
    case 'project':
      return { kind, schemaVersion, name: '', period: { start: null, end: null }, url: null };
    case 'eligibility':
      return { kind, schemaVersion, topic: 'work_authorization', statement: '' };
    case 'education':
      return {
        kind,
        schemaVersion,
        institution: null,
        credential: null,
        field: null,
        period: { start: null, end: null },
      };
    case 'certification':
      return { kind, schemaVersion, name: '', issuer: null, issued: null, expires: null };
    case 'accomplishment':
      return {
        kind,
        schemaVersion,
        text: '',
        use: 'free',
        action: null,
        object: null,
        method: null,
        context: null,
        skills: [],
        period: null,
        metrics: [],
      };
    case 'skill_claim':
      return { kind, schemaVersion, skill: '', detail: null };
  }
}

// the API keeps a name with each run of blanks as one space
const nameKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();

// The listed containers of a kind that have this name. There can be several: two jobs at one employer.
export const namesakes = (containers: ContainerResponse[], kind: ContainerKind, name: string) =>
  containers.filter(
    (container) => container.kind === kind && nameKey(container.name) === nameKey(name),
  );

// In use or waiting for a decision: neither retired nor only rejected
export const isLive = (fact: FactResponse) =>
  fact.status !== 'retired' && (fact.current !== null || fact.newest.status === 'pending');

// The kind of fact that says what a container is: its title, degree or dates
const HEADS: Record<ContainerKind, FactKind> = {
  job: 'employment',
  project: 'project',
  school: 'education',
};

// whether a fact of this kind is the one that says what its job, project or school is
export const isHead = (kind: FactKind) => Object.values(HEADS).includes(kind);

const headsOf = (container: ContainerResponse, facts: FactResponse[]) =>
  facts.filter(
    (fact) =>
      fact.containerId === container.id && fact.kind === HEADS[container.kind] && isLive(fact),
  );

export const headOf = (container: ContainerResponse, facts: FactResponse[]) =>
  headsOf(container, facts)[0];

// What a job, project or school is called where two of one name have to be told apart: what its own fact says,
// or else the container's name. Also the name where it has several such facts, as a school with two degrees does:
// one would name the other's lines.
export function placeName(
  { containers, facts }: FactsResponse,
  containerId: string | null,
): string | undefined {
  const container = containers.find(({ id }) => id === containerId);
  if (container === undefined) {
    return undefined;
  }
  const [head, ...more] = headsOf(container, facts);
  const title =
    head && more.length === 0 ? factText((head.current ?? head.newest).payload).main : '';
  return title || container.name;
}

// What a fact gives as the name of its employer, school or project
const statedName = (payload: FactPayload): string | null =>
  payload.kind === 'employment'
    ? payload.employer
    : payload.kind === 'education'
      ? payload.institution
      : payload.kind === 'project'
        ? payload.name
        : null;

// The container's name, where it is that of its employer, school or project. Null where it may not be: an
// import or a form names a container after a degree or a title when nothing else is stated, and nothing at all
// gets a placeholder. So where facts head the container, one of them must state the name.
export function ownName(container: ContainerResponse, facts: FactResponse[]): string | null {
  if (container.kind === 'project' && container.name === UNTITLED_PROJECT) {
    return null;
  }
  const heads = facts.filter(
    (fact) => fact.containerId === container.id && fact.kind === HEADS[container.kind],
  );
  const stated = heads.some((fact) => {
    const name = statedName((fact.current ?? fact.newest).payload);
    return name !== null && nameKey(name) === nameKey(container.name);
  });
  return heads.length === 0 || stated ? container.name : null;
}

function detailOf(container: ContainerResponse, facts: FactResponse[]): string {
  const head = headOf(container, facts);
  const payload = head && (head.current ?? head.newest).payload;
  switch (payload?.kind) {
    case 'employment':
      return [payload.title, periodText(payload.period)].filter((part) => part !== null).join(', ');
    case 'education':
      return [payload.credential, studyText(payload.period)]
        .filter((part) => part !== null)
        .join(', ');
    case 'project':
      return periodText(payload.period);
    default:
      return 'no title or dates';
  }
}

// How each container is named in a list of choices: with its title or dates where its name repeats, and
// with a number where those are the same too
export function placeLabels(
  containers: ContainerResponse[],
  facts: FactResponse[],
): Map<string, string> {
  const labels = containers.map((container) => ({
    container,
    label:
      namesakes(containers, container.kind, container.name).length > 1
        ? `${container.name}, ${detailOf(container, facts)}`
        : container.name,
  }));
  return new Map(
    labels.map(({ container, label }) => {
      const same = labels.filter(
        (other) => other.container.kind === container.kind && other.label === label,
      );
      const number = same.findIndex((other) => other.container === container) + 1;
      return [container.id, same.length > 1 ? `${label} (${number})` : label];
    }),
  );
}
