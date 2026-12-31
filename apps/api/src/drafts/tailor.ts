// What a model writes for a draft, and what code writes itself. The model picks the facts of one job or
// project and words them, with a label where a result belongs. Code puts the results in and checks every
// line, and where one does not pass, the user's own line takes its place, so that a draft is always usable.
// A repeated phrase is a flaw of style, not a false claim. The guards against it catch the forms that the local
// models produce, exactly; anything subtler is left to the user, who sees and approves each line, on purpose.
import {
  type Metric,
  placeOf,
  type PostingAnalysis,
  type ResumeDocument,
  type ResumeEntry,
  Unit,
  wordingsOf,
} from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import type { TailorInput, TailorReply } from '../llm/tasks/tailor-entry.js';
import { monthNow } from '../scoring/experience.js';
import { isValid } from '../scoring/settle.js';
import { type SkillEntry, termIndex } from '../scoring/terms.js';
import { checkPlacement, checkUnit, entryHeading } from '../truth/code-checks.js';
import { headed, holding, newestFirst, SKILLS } from './entries.js';

// The most lines of an entry, and the most skills
export const MAX_LINES = { newestJob: 5, job: 3, project: 2 } as const;
export const MAX_SKILLS = 20;

type Accomplishment = ApprovedFact & {
  payload: Extract<ApprovedFact['payload'], { kind: 'accomplishment' }>;
};
const isAccomplishment = (fact: ApprovedFact): fact is Accomplishment =>
  fact.payload.kind === 'accomplishment';
// those that may be used now
const usable = (facts: readonly ApprovedFact[], now: Date) =>
  facts.filter(isAccomplishment).filter(({ payload }) => isValid(payload, monthNow(now)));

// A job or project of a draft, with the accomplishments that are written under it
export type TailorEntry = {
  entryId: string;
  containerId: string | null;
  // the most lines
  max: number;
  facts: Accomplishment[];
};

type Head = { id: string; containerId: string; heading: Pick<ResumeEntry, 'dates'> };

// Where titles share an employer, their work is told apart by its dates: it stands under the newest title
// that had started by its end, and without a date under the newest one
function homeOf(heads: readonly Head[], { containerId, payload }: Accomplishment) {
  const own = heads.filter((head) => head.containerId === containerId);
  const date = payload.period?.end ?? payload.period?.start;
  if (!date || date === 'present') {
    return own[0];
  }
  return (
    own.find(({ heading }) => {
      const start = heading.dates?.start;
      const length = Math.min(start?.length ?? 0, date.length);
      return !start || start.slice(0, length) <= date.slice(0, length);
    }) ?? own.at(-1)
  );
}

// The jobs, then the projects, of a draft without the entries in `removed`
export function tailorEntries(
  facts: ApprovedFact[],
  removed: readonly string[],
  now: Date,
): TailorEntry[] {
  const held = holding(facts, now);
  const written = usable(facts, now);
  return (['employment', 'project'] as const).flatMap((kind) => {
    const heads = held
      .filter(({ payload, containerId }) => payload.kind === kind && containerId !== null)
      .map(({ factId, containerId, payload }) => ({
        id: factId,
        containerId: containerId!,
        heading: entryHeading(payload)!,
      }))
      .sort((a, b) => newestFirst(a.heading, b.heading));
    const under = new Map(written.map((fact) => [fact, homeOf(heads, fact)?.id]));
    return headed(held, kind, [], removed).map(({ id, containerId }, i) => {
      const own = written.filter((fact) => under.get(fact) === id);
      const limit =
        kind === 'project' ? MAX_LINES.project : i === 0 ? MAX_LINES.newestJob : MAX_LINES.job;
      return { entryId: id, containerId, max: Math.min(limit, own.length), facts: own };
    });
  });
}

// What the references and labels of a prompt stand for
export type TailorSource = {
  // the revision ids of F1, F2 and so on
  facts: string[];
  // `about` is what the result is about: its subject, or what was counted
  labels: Record<string, { fact: number; words: string; about: string }>;
};

// The past verb and the "-ing" verb of a result, as far as it has them, out of all its wordings: the verbs of
// each form come three together. The form without a verb, "latency from 90 ms to 20 ms", is not offered: a
// model does not fit it into a sentence.
function forms(metric: Metric): string[] {
  const all = wordingsOf({ ...metric, period: null });
  const { period } = metric;
  return [all[0], all[3]]
    .filter((words) => words !== undefined)
    .map((words) => (period === null ? words : `${words} ${period}`));
}

// The requirements that a resume shows. What a form asks or everyone claims is nothing to write a line about,
// or to put a skill first for.
const onResume = ({ groups }: PostingAnalysis) =>
  groups.filter((group) => placeOf(group) === 'resume').flatMap((group) => group.items);

// The prompt's input for one entry. It holds no id, no link and nothing of another entry.
export function tailorInput(
  analysis: PostingAnalysis,
  { max, facts }: TailorEntry,
): { input: TailorInput; source: TailorSource } {
  const labels: TailorSource['labels'] = {};
  let results = 0;
  const given = facts.map(({ payload }, i): TailorInput['facts'][number] => {
    const ref = `F${i + 1}`;
    if (payload.use === 'quote_only') {
      return { ref, quote: payload.text };
    }
    const ways = payload.metrics.map((metric) => {
      results += 1;
      const about = metric.type === 'count' ? metric.what : metric.subject;
      return forms(metric).map((words, k) => {
        const label = `M${results}${'ab'[k]}`;
        labels[label] = { fact: i, words, about };
        return `{${label}} ${words}`;
      });
    });
    return {
      ref,
      action: payload.action ?? undefined,
      object: payload.object ?? undefined,
      method: payload.method ?? undefined,
      context: payload.context ?? undefined,
      skills: payload.skills.length > 0 ? payload.skills : undefined,
      // a model copies the numbers of a line and then adds the label that holds them as well
      line: ways.length > 0 ? undefined : payload.text,
      results: ways.length > 0 ? ways : undefined,
    };
  });
  const requirements = onResume(analysis).map(({ kind, term, hard }, i) => ({
    ref: `R${i + 1}`,
    kind,
    term,
    hard,
  }));
  return {
    input: { maxLines: max, posting: { title: analysis.title, requirements }, facts: given },
    source: { facts: facts.map(({ revisionId }) => revisionId), labels },
  };
}

export type NewUnit = Pick<Unit, 'kind' | 'text' | 'supportingFactRevisionIds' | 'origin'>;

// The user's own line
const original = ({ revisionId, payload }: Accomplishment): NewUnit => ({
  kind: 'bullet',
  text: payload.text,
  supportingFactRevisionIds: [revisionId],
  origin: payload.use === 'quote_only' ? 'quoted' : 'fallback',
});

const originalLines = ({ facts, max }: Pick<TailorEntry, 'facts' | 'max'>) =>
  facts.slice(0, max).map(original);

const LABEL = /(\{M\d+[a-z]\})/;
// the full stop of a sentence, and not the dot of "U.S."
const FULL_STOP = /(?<!\.\p{L}|\.)\.$/u;
// these can't stand before a past verb, as in "by reduced". "by reducing" is good English.
const BEFORE_NO_PAST = /(?<![\p{L}\p{N}])(?:by|from|to)$/iu;

// The words of a text, case and punctuation aside
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean);

// A model may say what a label stands for and add the label too. Its own words then hold what the result is
// about, however few they are...
function restates(own: string, about: string): boolean {
  const phrase = wordsOf(about).join(' ');
  return phrase !== '' && ` ${wordsOf(own).join(' ')} `.includes(` ${phrase} `);
}

// ...and it may copy other words of the line, which then stand there twice
function saysTwice(line: string): boolean {
  const words = wordsOf(line);
  const runs = words.slice(3).map((_, i) => words.slice(i, i + 4).join(' '));
  return new Set(runs).size < runs.length;
}

// The text with each label replaced by its words, or null when a label is not one of a cited fact or puts a
// past verb after "by", "from" or "to", a result is stated twice or said in the model's own words too, words
// are written twice or a brace is left over. The text has no full stop at its end.
function filled(text: string, cited: readonly number[], labels: TailorSource['labels']) {
  const stated = new Set<string>();
  // the labels are the parts between the others, which the model typed itself
  const split = text.split(LABEL);
  const own = split.filter((_, i) => i % 2 === 0);
  const parts = split.map((part, i) => {
    if (i % 2 === 0) {
      return /[{}]/.test(part) ? null : part;
    }
    const label = part.slice(1, -1);
    const found = Object.hasOwn(labels, label) ? labels[label] : undefined;
    const result = label.slice(0, -1);
    // the label with "a" holds the past verb, or the one form of a count
    const misplaced = label.endsWith('a') && BEFORE_NO_PAST.test(split[i - 1]!.trimEnd());
    if (!found || !cited.includes(found.fact) || stated.has(result) || misplaced) {
      return null;
    }
    // "Reduced costs, {M1b}" would read "reduced costs, reducing costs by 40%"
    if (own.some((typed) => restates(typed, found.about))) {
      return null;
    }
    stated.add(result);
    return found.words;
  });
  if (parts.includes(null)) {
    return null;
  }
  const line = parts
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    // a first word in small letters only, which "iOS" is not
    .replace(/^\p{Ll}(?=\p{Ll}*(?![\p{L}\p{N}]))/u, (first) => first.toUpperCase())
    .replace(FULL_STOP, '');
  // punctuation alone says nothing
  return wordsOf(line).length === 0 || saysTwice(line) ? null : line;
}

// A worded line ends as the user's own line does, which is how a copied line ends
function endedAs(line: string, own: string): string {
  return FULL_STOP.test(own.trimEnd()) && !/[.!?…]$/.test(line)
    ? `${line.replace(/[,;:]$/, '')}.`
    : line;
}

type Checked = { facts: ApprovedFact[]; skills: SkillEntry[]; now: Date };

// The lines of an entry, from what the model replied. `entry` holds the facts that stand under it now, and
// `facts` all those in use now: both may be other ones than the prompt was built from.
export function linesFrom(
  reply: TailorReply['lines'],
  source: TailorSource,
  entry: Pick<TailorEntry, 'containerId' | 'max' | 'facts'>,
  { facts, skills, now }: Checked,
): NewUnit[] {
  const inUse = new Map(entry.facts.map((fact) => [fact.revisionId, fact]));
  const at = (ref: string) => {
    const index = /^F[1-9]\d*$/.test(ref) ? Number(ref.slice(1)) - 1 : -1;
    const fact = inUse.get(source.facts[index] ?? '');
    return fact && { index, fact };
  };
  const passes = (unit: NewUnit) => {
    const whole = { ...unit, id: '', revision: 1 };
    return [...checkUnit(whole, facts, skills, now), ...checkPlacement(whole, entry, facts)].every(
      ({ severity }) => severity !== 'error',
    );
  };

  const used = new Set<string>();
  const lines: NewUnit[] = [];
  for (const { facts: refs, text } of reply) {
    if (lines.length >= entry.max) {
      break;
    }
    const cited = [...new Set(refs)].map(at);
    const known = cited.filter((one) => one !== undefined);
    const [first] = known;
    if (!first || known.some(({ fact }) => used.has(fact.revisionId))) {
      continue;
    }
    const quoted = known.some(({ fact }) => fact.payload.use === 'quote_only');
    let written: NewUnit | undefined;
    if (known.length === cited.length) {
      if (quoted) {
        written = cited.length === 1 ? original(first.fact) : undefined;
      } else {
        const words = filled(
          text,
          known.map(({ index }) => index),
          source.labels,
        );
        const parsed =
          words === null
            ? undefined
            : Unit.shape.text.safeParse(endedAs(words, first.fact.payload.text));
        written = parsed?.success
          ? {
              kind: 'bullet',
              text: parsed.data,
              supportingFactRevisionIds: known.map(({ fact }) => fact.revisionId),
              origin: 'worded',
            }
          : undefined;
      }
    }
    const line = written && passes(written) ? written : original(first.fact);
    for (const id of line.supportingFactRevisionIds) {
      used.add(id);
    }
    lines.push(line);
  }
  return lines.length > 0 ? lines : originalLines(entry);
}

// The approved skills, those that a requirement names first and in the posting's order
export function skillItems(
  analysis: PostingAnalysis,
  facts: readonly ApprovedFact[],
  skills: readonly SkillEntry[],
  now: Date,
): NewUnit[] {
  const canonical = termIndex(skills);
  const wanted = onResume(analysis).map(({ term }) => canonical(term));
  const claims = new Map<string, { text: string; revisionId: string }>();
  for (const { revisionId, payload } of facts) {
    if (payload.kind === 'skill_claim' && isValid(payload, monthNow(now))) {
      const key = canonical(payload.skill);
      claims.set(key, claims.get(key) ?? { text: payload.skill, revisionId });
    }
  }
  const rank = (key: string) => {
    const at = wanted.indexOf(key);
    return at === -1 ? wanted.length : at;
  };
  return [...claims]
    .sort(([a], [b]) => rank(a) - rank(b))
    .slice(0, MAX_SKILLS)
    .map(([, { text, revisionId }]) => ({
      kind: 'skill_item',
      text,
      supportingFactRevisionIds: [revisionId],
      origin: 'quoted',
    }));
}

export type EntryReply = { source: TailorSource; lines: TailorReply['lines'] };

// What to write under each entry of the draft that tailoring writes: every job, project and the skills.
// `replies` holds what the model said, by entry id.
export function tailoredText(
  document: ResumeDocument,
  {
    analysis,
    replies,
    ...checked
  }: Checked & { analysis: PostingAnalysis; replies: ReadonlyMap<string, EntryReply> },
): Map<string, NewUnit[]> {
  const { facts, skills, now } = checked;
  const entries = tailorEntries(facts, document.removedEntries ?? [], now);
  return new Map(
    document.sections.flatMap(({ heading, entries: held }) => {
      if (heading === 'Education') {
        return [];
      }
      return held.map(({ id }): [string, NewUnit[]] => {
        if (heading === SKILLS) {
          return [id, skillItems(analysis, facts, skills, now)];
        }
        const entry = entries.find(({ entryId }) => entryId === id);
        const reply = replies.get(id);
        if (!entry) {
          return [id, []];
        }
        return [
          id,
          reply ? linesFrom(reply.lines, reply.source, entry, checked) : originalLines(entry),
        ];
      });
    }),
  );
}
