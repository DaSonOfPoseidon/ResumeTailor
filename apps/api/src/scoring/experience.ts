import type { Period } from '@resumetailor/shared';
import { contains, lowered, tidy } from '../common/words.js';
import type { ApprovedFact } from '../facts/facts.service.js';
import { type SkillEntry, termIndex } from './terms.js';

export type Experience = {
  // months in jobs, and months in jobs or projects
  professional: number;
  total: number;
  // the revisions whose dates were counted
  evidence: string[];
};

type Range = { from: number; to: number };

// A date as a number of months. A year alone could be any of its months.
export function monthOf(date: string, ifYearOnly: number): number {
  const [year, month] = date.split('-').map(Number);
  return year! * 12 + (month ?? ifYearOnly) - 1;
}

export const monthNow = (now: Date) => now.getUTCFullYear() * 12 + now.getUTCMonth();

// The months of a period, both ends included. What the dates leave open counts for the least: a year alone
// starts in December or ends in January, and a missing date gives nothing.
function rangeOf(period: Period | null, now: Date): Range | null {
  if (period === null || period.start === null || period.end === null) {
    return null;
  }
  const today = monthNow(now);
  const from = monthOf(period.start, 12);
  const to = Math.min(period.end === 'present' ? today : monthOf(period.end, 1), today);
  return from <= to ? { from, to } : null;
}

function countMonths(ranges: Range[]): number {
  const months = new Set<number>();
  for (const { from, to } of ranges) {
    for (let month = from; month <= to; month += 1) {
      months.add(month);
    }
  }
  return months.size;
}

// Experience that the given revisions back. An accomplishment without dates of its own counts for the job or
// project it belongs to, only a job's time is professional, and overlapping times count once.
export function monthsBackedBy(
  facts: readonly ApprovedFact[],
  revisionIds: ReadonlySet<string>,
  now: Date,
): Experience {
  // the dates of each container, from the fact that heads it
  const jobs = new Map<string, Range[]>();
  const projects = new Map<string, Range[]>();
  for (const { containerId, payload } of facts) {
    if ((payload.kind === 'employment' || payload.kind === 'project') && containerId !== null) {
      const dates = payload.kind === 'employment' ? jobs : projects;
      const range = rangeOf(payload.period, now);
      dates.set(containerId, [...(dates.get(containerId) ?? []), ...(range ? [range] : [])]);
    }
  }
  const professional: Range[] = [];
  const others: Range[] = [];
  const evidence: string[] = [];
  for (const { revisionId, containerId, payload } of facts) {
    if (
      !revisionIds.has(revisionId) ||
      (payload.kind !== 'employment' && payload.kind !== 'accomplishment')
    ) {
      continue;
    }
    const job = containerId === null ? undefined : jobs.get(containerId);
    const project = containerId === null ? undefined : projects.get(containerId);
    const own = rangeOf(payload.period, now);
    const ranges = payload.period !== null ? (own ? [own] : []) : (job ?? project ?? []);
    if (ranges.length > 0) {
      (job || payload.kind === 'employment' ? professional : others).push(...ranges);
      evidence.push(revisionId);
    }
  }
  return {
    professional: countMonths(professional),
    total: countMonths([...professional, ...others]),
    evidence,
  };
}

// The revisions of accomplishments that name the skill
export function backingSkill(
  facts: readonly ApprovedFact[],
  skill: string,
  skills: readonly SkillEntry[],
): Set<string> {
  const canonical = termIndex(skills);
  const wanted = canonical(skill);
  return new Set(
    facts
      .filter(
        ({ payload }) =>
          payload.kind === 'accomplishment' &&
          payload.skills.some((name) => canonical(name) === wanted),
      )
      .map(({ revisionId }) => revisionId),
  );
}

// The revisions of accomplishments that name the skill, in their list or as a whole word of their text. In
// the text one word is spelled as the posting or the skill list spell it ("ready to go" is not Go), and a name
// of several words may be in any case ("machine learning models"). A name of one or two letters is not read
// there: "Go", "C" or "R" is as often another word, an initial or a grade.
export function namingWork(
  facts: readonly ApprovedFact[],
  skill: string,
  skills: readonly SkillEntry[],
): Set<string> {
  const canonical = termIndex(skills);
  const names = skills
    .filter((entry) => canonical(entry.canonical) === canonical(skill))
    .flatMap((entry) => [entry.canonical, ...entry.synonyms]);
  const written = [skill, ...names].map(tidy).filter((name) => !/^\p{L}{1,2}$/u.test(name));
  const inText = facts.filter(({ payload }) => {
    if (payload.kind !== 'accomplishment') {
      return false;
    }
    const text = tidy(payload.text);
    return written.some((name) =>
      name.includes(' ') ? contains(lowered(text), lowered(name)) : contains(text, name),
    );
  });
  return new Set([
    ...backingSkill(facts, skill, skills),
    ...inText.map(({ revisionId }) => revisionId),
  ]);
}

export function monthsOfExperience(
  facts: readonly ApprovedFact[],
  skill: string,
  now: Date,
  skills: readonly SkillEntry[] = [],
): Experience {
  return monthsBackedBy(facts, backingSkill(facts, skill, skills), now);
}
