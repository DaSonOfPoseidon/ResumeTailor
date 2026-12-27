import { isDeepStrictEqual } from 'node:util';
import {
  EducationFields,
  FactPayload,
  type FactKind,
  type FactResponse,
  type FactRevisionResponse,
  type FactsResponse,
  graduationOf,
  Period,
  UNTITLED_PROJECT,
} from '@resumetailor/shared';
import { tidy } from '../common/words.js';

// Whether two facts say the same thing, told by code, for an import and for the record alike. Every doubt is
// "no": a double that stays is a nuisance, and a wrong merge hides a fact.

type Of<K extends FactKind> = Extract<FactPayload, { kind: K }>;
// gives every name of a skill one form (scoring/terms.ts)
type Canonical = (skill: string) => string;

// An active fact, as far as it takes to tell whether another says the same
export type LiveFact = {
  factId: string;
  kind: FactKind;
  containerId: string | null;
  // every version of it that counts: the one in use and a pending one, or the rejected one where there is neither
  payloads: FactPayload[];
  inUse: boolean;
  // nothing of it is in use or waiting
  rejected: boolean;
};
export type RecordedFact = LiveFact & Pick<FactResponse, 'current' | 'newest'>;

const counting = ({ current, newest }: FactResponse): FactRevisionResponse[] => [
  ...(current ? [current] : []),
  ...(newest.status === 'pending' && newest.id !== current?.id ? [newest] : []),
];

export function asLive(fact: FactResponse): RecordedFact {
  const versions = counting(fact);
  return {
    factId: fact.id,
    kind: fact.kind,
    containerId: fact.containerId,
    payloads: (versions.length > 0 ? versions : [fact.newest]).map(({ payload }) => payload),
    inUse: fact.current !== null,
    rejected: versions.length === 0,
    current: fact.current,
    newest: fact.newest,
  };
}

// The active facts of a record, the one to keep of two doubles first: in use, then waiting, then rejected, and the
// older of two alike
export function liveFacts({ facts }: FactsResponse): RecordedFact[] {
  const rank = ({ inUse, rejected }: LiveFact) => (inUse ? 0 : rejected ? 2 : 1);
  return facts
    .filter(({ status }) => status === 'active')
    .map(asLive)
    .sort((a, b) => rank(a) - rank(b));
}

// A name without case, punctuation and spacing. "+" and "#" belong to one: "C", "C++" and "C#" are three.
const nameKey = (name: string) =>
  tidy(name)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}+#]+/gu, ' ')
    .trim();

// A line of the record: only spacing, case, the forms of quotation marks and dashes and a final full stop aside
export const lineKey = (line: string) => tidy(line).toLowerCase().replace(/ ?\.$/, '');

const sameName = (a: string | null, b: string | null) =>
  a !== null && b !== null && nameKey(a) !== '' && nameKey(a) === nameKey(b);
// a name that one side doesn't give fits any
const fits = (a: string | null, b: string | null) => a === null || b === null || sameName(a, b);

// equal as far as both give it
function datesFit(a: string | null, b: string | null): boolean {
  if (a === null || b === null) {
    return true;
  }
  if (a === 'present' || b === 'present') {
    return a === b;
  }
  const length = Math.min(a.length, b.length);
  return a.slice(0, length) === b.slice(0, length);
}

const joined = (a: Period, b: Period): Period => ({
  start: a.start ?? b.start,
  end: a.end ?? b.end,
});
const periodsFit = (a: Period, b: Period) =>
  datesFit(a.start, b.start) && datesFit(a.end, b.end) && Period.safeParse(joined(a, b)).success;

// the one date of a school is its graduation, at whichever end it stands
const schoolDates = (period: Period): Period => {
  const graduation = graduationOf(period);
  return graduation === null ? period : { start: null, end: graduation };
};

// "Bachelor of Science - BS" says its name twice: what follows the last dash is taken off where it abbreviates what
// stands before, with two capitals or more, the first of them that of the name
function unabbreviated(name: string): string {
  const [, full, short] = /^(.*\S) - (\p{Lu}[\p{L}.]{0,7})$/u.exec(name) ?? [];
  return short !== undefined &&
    (short.match(/\p{Lu}/gu)?.length ?? 0) >= 2 &&
    short[0]!.toLowerCase() === full![0]!.toLowerCase()
    ? full!
    : name;
}

// The field of a school, which a resume writes by itself or after a comma of the credential: each part that is
// said of it, once. What compares two schools and what fills one from another both read it here.
function fieldsOf({ credential, field }: Of<'education'>): string[] {
  const [, ...after] = (credential ?? '').split(',');
  const parts = [...after, ...(field ?? '').split(',')]
    .map((part) => part.trim())
    .filter((part) => nameKey(part) !== '');
  return parts.filter(
    (part, at) => parts.findIndex((other) => nameKey(other) === nameKey(part)) === at,
  );
}

// The parts of b that a doesn't name. A list reads the same with a comma before its "and" and without: then the
// words of the whole are the same, and b names nothing more.
function partsBeyond(a: Of<'education'>, b: Of<'education'>): string[] {
  const [has, more] = [a, b].map((school) => fieldsOf(school).map(nameKey)) as [string[], string[]];
  return has.join(' ') === more.join(' ')
    ? []
    : fieldsOf(b).filter((part) => !has.includes(nameKey(part)));
}

// the credential before a comma, without what abbreviates it
const credentialName = ({ credential }: Of<'education'>) =>
  nameKey(unabbreviated(tidy((credential ?? '').split(',')[0]!)));

// The same credential, and every part of one field stands in the other. A credential that only begins with the other
// is another one.
function sameCredential(a: Of<'education'>, b: Of<'education'>): boolean {
  if ((a.credential === null) !== (b.credential === null)) {
    return false;
  }
  const name = credentialName(a);
  return (
    (a.credential === null || name !== '') &&
    name === credentialName(b) &&
    (partsBeyond(a, b).length === 0 || partsBeyond(b, a).length === 0)
  );
}

// b is of the kind of a
const SAME: {
  [K in FactKind]: (a: Of<K>, b: Of<K>, canonical: Canonical) => boolean;
} = {
  employment: (a, b) =>
    sameName(a.employer, b.employer) &&
    sameName(a.title, b.title) &&
    periodsFit(a.period, b.period),
  project: (a, b) =>
    sameName(a.name, b.name) &&
    nameKey(a.name) !== nameKey(UNTITLED_PROJECT) &&
    periodsFit(a.period, b.period) &&
    (a.url === null || b.url === null || a.url === b.url),
  education: (a, b) =>
    sameName(a.institution, b.institution) &&
    periodsFit(schoolDates(a.period), schoolDates(b.period)) &&
    sameCredential(a, b),
  skill_claim: (a, b, canonical) => canonical(a.skill) === canonical(b.skill),
  certification: (a, b) =>
    sameName(a.name, b.name) &&
    fits(a.issuer, b.issuer) &&
    datesFit(a.issued, b.issued) &&
    datesFit(a.expires, b.expires),
  accomplishment: (a, b) => lineKey(a.text) === lineKey(b.text),
  eligibility: (a, b) => a.topic === b.topic && lineKey(a.statement) === lineKey(b.statement),
};

export function samePayload(a: FactPayload, b: FactPayload, canonical: Canonical): boolean {
  const same = SAME[a.kind] as (x: FactPayload, y: FactPayload, c: Canonical) => boolean;
  return a.kind === b.kind && same(a, b, canonical);
}

// Every version of both says the same. A line is the same only within one job or project.
function sameFact(a: LiveFact, b: LiveFact, canonical: Canonical): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'accomplishment' && (a.containerId === null || a.containerId !== b.containerId)) {
    return false;
  }
  return a.payloads.every((x) => b.payloads.every((y) => samePayload(x, y, canonical)));
}

// The doubles among these facts, each group in the order that they are given in. A group holds facts that fit
// exactly the same facts: one that fits two which don't fit each other, such as a job without dates beside the same
// job held twice, stands in none.
export function groupsOf<T extends LiveFact>(facts: readonly T[], canonical: Canonical): T[][] {
  const near: number[][] = facts.map((_, i) => [i]);
  facts.forEach((a, i) => {
    for (let j = i + 1; j < facts.length; j += 1) {
      if (sameFact(a, facts[j]!, canonical)) {
        near[i]!.push(j);
        near[j]!.push(i);
      }
    }
  });
  const groups = new Map<string, T[]>();
  facts.forEach((fact, i) => {
    const key = near[i]!.sort((a, b) => a - b).join();
    groups.set(key, [...(groups.get(key) ?? []), fact]);
  });
  return [...groups.values()].filter((group) => group.length > 1);
}

// The facts of these that a new one says again, in the order that they are given in. None where it fits two that
// don't fit each other.
export function matchesOf<T extends LiveFact>(
  payload: FactPayload,
  facts: readonly T[],
  canonical: Canonical,
): T[] {
  const matching = facts.filter(({ payloads }) =>
    payloads.every((one) => samePayload(one, payload, canonical)),
  );
  const agree = matching.every((a, i) =>
    matching.slice(i + 1).every((b) => sameFact(a, b, canonical)),
  );
  return agree ? matching : [];
}

// what the kept fact states, and what it leaves empty and the other one states
function added(kept: FactPayload, other: FactPayload, canonical: Canonical): FactPayload {
  switch (kept.kind) {
    case 'employment': {
      const more = other as Of<'employment'>;
      return {
        ...kept,
        location: kept.location ?? more.location,
        period: joined(kept.period, more.period),
      };
    }
    case 'project': {
      const more = other as Of<'project'>;
      return { ...kept, url: kept.url ?? more.url, period: joined(kept.period, more.period) };
    }
    case 'education': {
      const more = other as Of<'education'>;
      const lacking = partsBeyond(kept, more).join(', ') || null;
      return {
        ...kept,
        field: kept.field ?? EducationFields.shape.field.safeParse(lacking).data ?? null,
        period: joined(kept.period, schoolDates(more.period)),
      };
    }
    case 'certification': {
      const more = other as Of<'certification'>;
      return {
        ...kept,
        issuer: kept.issuer ?? more.issuer,
        issued: kept.issued ?? more.issued,
        expires: kept.expires ?? more.expires,
      };
    }
    case 'skill_claim':
      return { ...kept, detail: kept.detail ?? (other as Of<'skill_claim'>).detail };
    case 'accomplishment': {
      const more = other as Of<'accomplishment'>;
      const known = new Set(kept.skills.map(canonical));
      return {
        ...kept,
        action: kept.action ?? more.action,
        object: kept.object ?? more.object,
        method: kept.method ?? more.method,
        context: kept.context ?? more.context,
        period:
          kept.period && more.period
            ? joined(kept.period, more.period)
            : (kept.period ?? more.period),
        skills: [...kept.skills, ...more.skills.filter((s) => !known.has(canonical(s)))].slice(
          0,
          40,
        ),
        // never some of each: two readings of one result would stand side by side
        metrics: kept.metrics.length > 0 ? kept.metrics : more.metrics,
      };
    }
    case 'eligibility':
      return kept;
  }
}

// The kept fact with what it leaves empty and the other one states. Nothing that is stated is overwritten or added
// to: a school's field that is filled in stays, whatever more the other says of it. Null where nothing is added, or
// where the two would not make a valid fact.
export function filled(
  kept: FactPayload,
  other: FactPayload,
  canonical: Canonical,
): FactPayload | null {
  // where the one date of a school stands is no difference
  const base = kept.kind === 'education' ? { ...kept, period: schoolDates(kept.period) } : kept;
  const merged = added(base, other, canonical);
  if (isDeepStrictEqual(merged, base)) {
    return null;
  }
  return FactPayload.safeParse(merged).data ?? null;
}
