import {
  amountText,
  type FactPayload,
  type FactResponse,
  type FactSuggestion,
  type GapItem,
  isWebLink,
  type Metric,
  wordingsOf,
} from '@resumetailor/shared';
import { FIELDS, PARTS } from './fact-editor';
import { orNull, problemOf, type ResultValues, validOf, valuesOf } from './result-values';

// What the user ticks and types for one item of "Fill the gaps", and the fact that it gives. Nothing of a fact
// changes but what was ticked or typed, and only what the page shows.

// the API's limits of one fact, from packages/shared
const MAX_RESULTS = 20;
const MAX_SKILLS = 40;
// how many of the record's skills are offered
const OFFERED = 12;

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;
export type Answers = {
  // the results that code could place in the line
  results: { metric: Metric; ticked: boolean }[];
  // those it couldn't, which the user completes in the form
  drafts: { values: ResultValues; label: string; ticked: boolean }[];
  // those that the line names, then the other skills of the record
  skills: { name: string; found: boolean; ticked: boolean }[];
  // by field
  typed: Partial<Record<string, string>>;
};

export type TypedField = { key: string; label: string; hint?: string; example?: string };

const amountsOf = (draft: FactSuggestion['drafts'][number]) =>
  draft.type === 'count'
    ? amountText(draft.value, draft.unit, draft.atLeast)
    : draft.type === 'change'
      ? amountText(draft.by, draft.unit)
      : `${amountText(draft.from, draft.unit)} to ${amountText(draft.to, draft.unit)}`;

const lower = (name: string) => name.toLowerCase();

// each skill once, in its first writing
function unique(names: string[]): string[] {
  const seen = new Map<string, string>();
  for (const name of names) {
    if (!seen.has(lower(name))) {
      seen.set(lower(name), name);
    }
  }
  return [...seen.values()];
}

// The skills of the facts in use, those of the same job, project or school first
function recordSkills(record: FactResponse[], containerId: string | null): string[] {
  const near = (fact: FactResponse) =>
    containerId !== null && fact.containerId === containerId ? 0 : 1;
  return [...record]
    .filter((fact) => fact.status === 'active' && fact.current !== null)
    .sort((a, b) => near(a) - near(b))
    .flatMap(({ current }) => {
      const payload = current!.payload;
      return payload.kind === 'accomplishment'
        ? payload.skills
        : payload.kind === 'skill_claim'
          ? [payload.skill]
          : [];
    });
}

export function answersFor(item: GapItem, record: FactResponse[]): Answers {
  const { payload, suggestion, gaps, containerId } = item;
  const found = suggestion?.skills ?? [];
  const taken = new Set(
    [...(payload.kind === 'accomplishment' ? payload.skills : []), ...found.map((s) => s.name)].map(
      lower,
    ),
  );
  const offered = gaps.includes('skills')
    ? unique(recordSkills(record, containerId))
        .filter((name) => !taken.has(lower(name)))
        .slice(0, OFFERED)
    : [];
  return {
    results: (suggestion?.results ?? []).map((metric) => ({
      metric: { ...metric, id: crypto.randomUUID() },
      ticked: true,
    })),
    drafts: (suggestion?.drafts ?? []).map((draft) => ({
      values: valuesOf({ ...draft, id: crypto.randomUUID() }),
      label: amountsOf(draft),
      ticked: false,
    })),
    skills: [
      ...found.map(({ name, sure }) => ({ name, found: true, ticked: sure })),
      ...offered.map((name) => ({ name, found: false, ticked: false })),
    ],
    typed: {},
  };
}

// what a reading read: a quoted line is used as it is, so nothing is read out of it
const readFrom = (payload: FactPayload) =>
  payload.kind === 'accomplishment' ? `${payload.use} ${payload.text}` : '';

export const lineChanged = (before: GapItem, after: GapItem) =>
  readFrom(before.payload) !== readFrom(after.payload);

// The answers over the fact as it is now, after a change elsewhere. What it holds by now isn't offered again, and
// nothing that was read from another line stays ticked.
export function rebased(answers: Answers, before: GapItem, after: GapItem): Answers {
  const { payload } = after;
  if (payload.kind !== 'accomplishment') {
    return answers;
  }
  const changed = lineChanged(before, after);
  const worded = new Set(payload.metrics.flatMap(wordingsOf));
  const held = (metric: Metric) => wordingsOf(metric).some((wording) => worded.has(wording));
  const skills = new Set(payload.skills.map(lower));
  const drafts = answers.drafts.filter(({ values }) => !validOf([values]).some(held));
  return {
    ...answers,
    results: changed ? [] : answers.results.filter(({ metric }) => !held(metric)),
    // a ticked one may hold what the user typed: it stays, to be ticked again
    drafts: changed
      ? drafts.filter(({ ticked }) => ticked).map((draft) => ({ ...draft, ticked: false }))
      : drafts,
    skills: answers.skills.filter(
      ({ name, found }) => !(changed && found) && !skills.has(lower(name)),
    ),
  };
}

// The record's skills are asked for only while the fact lacks skills
const skillShown = (item: GapItem, skill: Answers['skills'][number]) =>
  skill.found || item.gaps.includes('skills');

// The fields that are typed into, for what the fact lacks
export function typedFields({ payload, gaps }: GapItem): TypedField[] {
  const fields: TypedField[] = FIELDS[payload.kind].filter(({ key }) =>
    (gaps as string[]).includes(key === 'url' ? 'link' : key),
  );
  if (gaps.includes('dates') && 'period' in payload) {
    if (!payload.period?.start) {
      fields.push({ key: 'start', label: 'From' });
    }
    if (!payload.period?.end) {
      fields.push({ key: 'end', label: 'To' });
    }
  }
  if (payload.kind === 'accomplishment') {
    if (gaps.includes('parts')) {
      fields.push(
        ...PARTS.filter(
          ({ key }) => (key === 'action' || key === 'object') && payload[key] === null,
        ),
      );
    }
    if (gaps.includes('skills')) {
      fields.push({ key: 'other', label: 'Other skills', hint: 'Separate them with commas.' });
    }
  }
  return fields;
}

// The fact with what was ticked and typed added to it. A ticked draft is left out until it is complete, or
// altogether where the editor takes it as it is.
export function payloadOf(item: GapItem, answers: Answers, { drafts = true } = {}): FactPayload {
  const { payload } = item;
  const typed = Object.fromEntries(
    typedFields(item).flatMap(({ key }) => {
      const value = orNull(answers.typed[key] ?? '');
      return value === null ? [] : [[key, value]];
    }),
  ) as Record<string, string | undefined>;
  const { start, end, other, ...fields } = typed;
  const changed: Record<string, unknown> = { ...payload, ...fields };
  if ((start !== undefined || end !== undefined) && 'period' in payload) {
    changed['period'] = {
      start: start ?? payload.period?.start ?? null,
      end: end?.toLowerCase() ?? payload.period?.end ?? null,
    };
  }
  return payload.kind === 'accomplishment'
    ? withFound(changed as Accomplishment, payload, item, answers, other, drafts)
    : (changed as FactPayload);
}

function withFound(
  changed: Accomplishment,
  before: Accomplishment,
  item: GapItem,
  answers: Answers,
  other: string | undefined,
  drafts: boolean,
): Accomplishment {
  const skills = [
    ...answers.skills.filter((s) => s.ticked && skillShown(item, s)).map((s) => s.name),
    ...(other ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== ''),
  ];
  const results = [
    ...answers.results.filter(({ ticked }) => ticked).map(({ metric }) => metric),
    ...(drafts ? validOf(tickedDrafts(answers)) : []),
  ];
  return {
    ...changed,
    skills: skills.length > 0 ? unique([...before.skills, ...skills]) : before.skills,
    metrics: [...before.metrics, ...results],
  };
}

export const tickedDrafts = (answers: Answers): ResultValues[] =>
  answers.drafts.filter(({ ticked }) => ticked).map(({ values }) => values);

// whether anything is ticked or typed
export const isChosen = (item: GapItem, answers: Answers) =>
  tickedDrafts(answers).length > 0 ||
  JSON.stringify(payloadOf(item, answers)) !== JSON.stringify(item.payload);

export function draftProblem({ values, label, ticked }: Answers['drafts'][number]): string | null {
  const problem = ticked ? problemOf(values) : null;
  return (
    problem && `Please check: ${label}, “${problem.label}”: ${problem.why}. Fix it, or untick it.`
  );
}

export function linkProblem(item: GapItem, answers: Answers): string | null {
  const url = typedFields(item).some(({ key }) => key === 'url')
    ? orNull(answers.typed['url'] ?? '')
    : null;
  return url === null || isWebLink(url)
    ? null
    : 'The link must be a web address that starts with "http://" or "https://".';
}

// a fact has room for only so much
export function limitProblems(item: GapItem, answers: Answers): string[] {
  const payload = payloadOf(item, answers);
  if (payload.kind !== 'accomplishment') {
    return [];
  }
  const results = payload.metrics.length - MAX_RESULTS;
  const skills = payload.skills.length - MAX_SKILLS;
  return [
    ...(results > 0
      ? [`A fact has room for ${MAX_RESULTS} results. Untick ${results} of them.`]
      : []),
    ...(skills > 0 ? [`A fact has room for ${MAX_SKILLS} skills. Take ${skills} away.`] : []),
  ];
}
