// The code checks of one unit of a resume's text against the approved facts that are given as its evidence.
// Numbers are never read for what they mean: text is compared with text. In this order:
//   1. A unit that is the original line of a cited accomplishment passes the number, name, skill and verb
//      checks. Its evidence is still checked.
//   2. A cited quote-only fact is used as exactly that line, and with no other fact.
//   3. These are masked, as whole occurrences: every wording of a result of a cited fact, a name of a skill
//      or of the record that the text may use and that holds a number, and a compound such as "four-person"
//      that stands in the line or a part of a cited accomplishment. An occurrence doesn't count where the
//      number goes on before or after it.
//   4. A length of experience passes only as "N years of experience" (or months) at the start of the text,
//      also after "With", "Over" or "<job title> with", optionally "with <skill>" or "in <skill>", and then the
//      end of the text or a full stop. The cited facts' dates have to show that much time in jobs, for a skill
//      in the facts that name it, and after "Over" more than that.
//   5. Whatever numbersIn still finds is an error, years and dates included: dates stand in the entry heading.
// Left to the AI verifier and the user's approval, on purpose: misleading words around a right wording
// ("helped a team that cut load time by 30%", "failed to cut load time by 30%", "cut load time by 30% for
// some users") or around a name that holds a number, which cited fact a compound came from, the word "one",
// a fraction named in the singular ("a third", "a tenth"), and vague amounts ("many", "several").
// A false error is put right by rewording. The skill and name checks read the text as English, and a
// technology or a name that neither the dictionary nor the record knows is left to the verifier.
import {
  type CodeCheckCode,
  type CodeCheckResult,
  type FactPayload,
  isCompound,
  type Metric,
  numbersIn,
  type ResumeEntry,
  type Unit,
  wordingsOf,
} from '@resumetailor/shared';
import { findWhole, lowered, tidy } from '../common/words.js';
import type { ApprovedFact } from '../facts/facts.service.js';
import { backingSkill, monthNow, monthsBackedBy } from '../scoring/experience.js';
import { isValid } from '../scoring/settle.js';
import { type SkillEntry, termIndex } from '../scoring/terms.js';

// Stored with each unit's validation: raise it when what these checks accept changes
export const CODE_CHECKS_VERSION = 1;

// A text in the two forms that are searched: as written and in lower case, position by position. A long
// dash parts two words, so it is set apart before tidy makes a hyphen of it.
type Text = { text: string; lower: string };
const read = (raw: string): Text => {
  const text = tidy(raw.replace(/[\u2014\u2015]/g, ' $& '));
  return { text, lower: lowered(text) };
};

type Span = { start: number; end: number };
type Name = { name: string; written: string };

const problem = (code: CodeCheckCode, quote: string | null, message: string): CodeCheckResult => ({
  code,
  severity: code === 'strong_verb' ? 'warning' : 'error',
  quote,
  message,
});

function spansOf({ lower }: Text, name: string): Span[] {
  return [...findWhole(lower, name)].map((start) => ({ start, end: start + name.length }));
}
const within = (inner: Span, outer: Span) => inner.start >= outer.start && inner.end <= outer.end;
const capital = (char: string | undefined) => /\p{Lu}/u.test(char ?? '');

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;

// The line of an accomplishment and its parts
const partsOf = ({ text, action, object, method, context }: Accomplishment) =>
  [text, action, object, method, context].filter((part) => part !== null);
// The words of a result, its numbers and time span aside
const wordsOfResult = (metric: Metric) =>
  metric.type === 'count' ? [metric.lead, metric.what] : [metric.subject];
// Everything an accomplishment says, its skills aside
const saidBy = (payload: Accomplishment) => [
  ...partsOf(payload),
  ...payload.metrics.flatMap(wordsOfResult),
];

// The words of a fact
function textsOf(payload: FactPayload): (string | null)[] {
  switch (payload.kind) {
    case 'employment':
      return [payload.title];
    case 'accomplishment':
      return [...saidBy(payload), ...payload.skills];
    case 'skill_claim':
      return [payload.skill, payload.detail];
    case 'education':
      return [payload.credential, payload.field];
    case 'certification':
      return [payload.name];
    case 'eligibility':
      return [payload.statement];
    case 'project':
      return [payload.name];
  }
}

// The employers, schools, job titles, degrees, certifications and projects of the record
function recordNames(payload: FactPayload): Name[] {
  const written =
    payload.kind === 'employment'
      ? [payload.employer, payload.title]
      : payload.kind === 'education'
        ? [payload.institution, payload.credential]
        : payload.kind === 'certification' || payload.kind === 'project'
          ? [payload.name]
          : [];
  return written
    .filter((name) => name !== null)
    .flatMap((name) => {
      const full = read(name).text;
      // "Example Works Inc." is also "Example Works"
      const short = full.replace(
        /,? (?:inc|llc|ltd|corp|corporation|gmbh|limited|co|plc)\.?$/i,
        '',
      );
      return [...new Set([full, short])].map((form) => ({ name: lowered(form), written: form }));
    });
}

// Skills that are also everyday words count only with a capital letter
const EVERYDAY = new Set(
  (
    'access angular assembly bash c chef d dart elixir excel express flask go helm hive julia less make ' +
    'node notion outlook pig processing puppet r react rest ruby rust salesforce salt sass sketch slack ' +
    'snowflake spark spring storm svelte swift teams unity unreal word'
  ).split(' '),
);

// Where a text names the skill
function skillSpans(source: Text, name: string): Span[] {
  const { text } = source;
  return spansOf(source, name).filter(({ start, end }) => {
    if (EVERYDAY.has(name) && !capital(text[start])) {
      return false;
    }
    // "go-to", "R&D", "C-level", but "Go-based" names the language
    if (
      name.length <= 2 &&
      (/[-&'.]/.test(text[start - 1] ?? '') ||
        /^(?:[&']|\.\p{L}|-(?:to|live|level|suite|getter|ahead|around|forward|between)(?!\p{L}))/iu.test(
          text.slice(end, end + 10),
        ))
    ) {
      return false;
    }
    // the "js" of "Node.js"
    if (
      !name.startsWith('.') &&
      /[\p{L}\p{N}]\.$/u.test(text.slice(Math.max(0, start - 2), start))
    ) {
      return false;
    }
    // the season
    return !(name === 'spring' && /^ (?:19|20)\d\d/.test(text.slice(end, end + 6)));
  });
}

// as an exact line is compared: blanks run together, and one final full stop left out
const asLine = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/\.$/, '');

// what may not stand before a masked piece: it would belong to it, or carry a number on
const RUNS_INTO = /[\p{L}\p{N}\p{Sc}.,\-–+~#/]$/u;
// what may not follow it, as the word or the number would go on: "30%+", "30.5", and after a blank a sign or
// a word of scale or unit, as in "30 %", "$5 M", "30 per cent" or "3 times"
const GOES_ON =
  /^(?:[\p{L}\p{N}\p{Sc}%‰×+\-–]|[.,]\p{N}| (?:[\p{Sc}%‰×]|(?:per ?cent|pct|x|times|fold|k|mm?|mn|mil|mio|bn?|bil|tn?|tr|trn|grand|lakhs?|crores?)(?![\p{L}\p{N}-])))/u;

function* placesOf(lower: string, phrase: string): Generator<Span> {
  for (let at = lower.indexOf(phrase); at !== -1; at = lower.indexOf(phrase, at + 1)) {
    yield { start: at, end: at + phrase.length };
  }
}

// The text with every whole occurrence blanked out, the longest first; nothing is blanked twice
function masked({ text, lower }: Text, found: Span[], length: Span | null): string {
  const chars = text.split('');
  const taken = new Uint8Array(chars.length);
  const take = ({ start, end }: Span) => {
    taken.fill(1, start, end);
    chars.fill(' ', start, end);
  };
  if (length) {
    take(length);
  }
  for (const span of [...found].sort((a, b) => b.end - b.start - (a.end - a.start))) {
    const { start, end } = span;
    if (
      !RUNS_INTO.test(lower.slice(Math.max(0, start - 2), start)) &&
      !GOES_ON.test(lower.slice(end, end + 12)) &&
      !taken.subarray(start, end).includes(1)
    ) {
      take(span);
    }
  }
  return chars.join('');
}

const LENGTH = /^(\d+)\+? (year|month)s? of experience/;
// the end of the text, or a full stop
const ENDS = /^(?:\.?$|\. )/;

// A length of experience at the start of the text: also after "With", "Over" or "<job title> with", and
// optionally "with <one skill>" or "in <one skill>" before it ends
function lengthOfExperience(
  lower: string,
  titles: readonly string[],
  groups: ReadonlyMap<string, ReadonlySet<string>>,
): { number: Span; months: number; skill: string | null } | null {
  for (const lead of ['', 'with ', 'over ', ...titles.map((title) => `${title} with `)]) {
    const found = lower.startsWith(lead) ? LENGTH.exec(lower.slice(lead.length)) : null;
    if (!found) {
      continue;
    }
    const end = lead.length + found[0].length;
    const number = { start: lead.length, end };
    // "over" says more than the number, by a month at the least
    const months = Number(found[1]) * (found[2] === 'year' ? 12 : 1) + (lead === 'over ' ? 1 : 0);
    if (ENDS.test(lower.slice(end))) {
      return { number, months, skill: null };
    }
    const joint = /^ (?:with|in) /.exec(lower.slice(end, end + 6))?.[0];
    if (joint === undefined) {
      return null;
    }
    const from = end + joint.length;
    for (const [skill, names] of groups) {
      for (const name of names) {
        if (lower.startsWith(name, from) && ENDS.test(lower.slice(from + name.length))) {
          return { number, months, skill };
        }
      }
    }
    return null;
  }
  return null;
}

// after "to" and "helped", the base form is the verb
const BASE = '(?<=\\b(?:to|helped) )';
const VERBS: Record<string, RegExp> = {
  lead: /\b(?:led(?! to\b)|leads(?! to\b)|lead(?= (?:a|an|the|our|all) )|(?<=\b(?:to|helped) )lead(?! time)|(?<!\b(?:a|an|the) )leading(?! to\b))\b/,
  own: new RegExp(`${BASE}own\\b|\\b(?:owned|owns|owning)\\b`),
  architect: new RegExp(`${BASE}architect\\b|\\b(?:architected|architecting|architects)\\b`),
  head: new RegExp(`${BASE}head\\b|\\b(?:headed|heading)\\b`),
  direct: new RegExp(`${BASE}direct\\b|\\b(?:directed|directs|directing)\\b`),
  manage: /\b(?:managed|manages|managing|manage)\b/,
  found: new RegExp(`${BASE}found\\b|\\b(?:founded|founds|founding)\\b`),
  spearhead: new RegExp(`${BASE}spearhead\\b|\\bspearhead(?:ed|s|ing)?\\b`),
  drive: new RegExp(`${BASE}drive\\b|(?<!-)\\b(?:drove|drives|driven|driving)\\b`),
  pioneer: new RegExp(`${BASE}pioneer\\b|\\bpioneer(?:ed|s|ing)?\\b`),
};
// the verbs that a job title shows
const TITLED: [RegExp, string[]][] = [
  [/\b(?:manager|lead|leader)\b/, ['manage', 'lead']],
  [/\bdirector\b/, ['direct', 'manage', 'lead']],
  [/\bhead\b/, ['head', 'manage', 'lead']],
  [/\bfounder\b/, ['found']],
  [/\barchitect\b/, ['architect']],
  [/\bowner\b/, ['own']],
];

export function checkUnit(
  unit: Unit,
  facts: ApprovedFact[],
  skills: SkillEntry[],
  now: Date,
): CodeCheckResult[] {
  const results: CodeCheckResult[] = [];
  // the same number or evidence can be wrong more than once
  const once = () => [
    ...new Map(results.map((result) => [JSON.stringify(result), result])).values(),
  ];
  const source = read(unit.text);
  const { text, lower } = source;
  const today = monthNow(now);

  // the evidence
  const approved = new Map(facts.map((fact) => [fact.revisionId, fact]));
  const evidence = new Map<string, ApprovedFact>();
  if (unit.supportingFactRevisionIds.length === 0) {
    results.push(problem('evidence_invalid', null, 'No fact supports this text.'));
  }
  for (const id of unit.supportingFactRevisionIds) {
    const fact = approved.get(id);
    if (!fact) {
      results.push(
        problem('evidence_invalid', null, 'A supporting fact is not approved or in use.'),
      );
    } else if (!isValid(fact.payload, today)) {
      results.push(
        problem('evidence_invalid', null, 'A supporting fact has not started yet or has expired.'),
      );
    } else {
      evidence.set(id, fact);
    }
  }

  // a quote-only line, and the exact line
  const line = asLine(unit.text);
  const cited = new Set(unit.supportingFactRevisionIds);
  const quoted = [...cited].flatMap((id) => {
    const payload = approved.get(id)?.payload;
    return payload?.kind === 'accomplishment' && payload.use === 'quote_only'
      ? [asLine(payload.text)]
      : [];
  });
  if (quoted.length > 0 && (cited.size > 1 || !quoted.includes(line))) {
    results.push(
      problem(
        'quote_changed',
        null,
        'A quote-only line is used word for word, on its own, or not at all.',
      ),
    );
  }
  const used = [...evidence.values()];
  const accomplishments = used.flatMap(({ payload }) =>
    payload.kind === 'accomplishment' ? [payload] : [],
  );
  if (accomplishments.some((payload) => asLine(payload.text) === line)) {
    return once();
  }
  // the jobs, schools and projects that the evidence belongs to
  const homes = new Set(used.map(({ containerId }) => containerId).filter((id) => id !== null));
  const around = facts.filter(
    ({ containerId, payload }) =>
      containerId !== null &&
      homes.has(containerId) &&
      (payload.kind === 'employment' || payload.kind === 'education' || payload.kind === 'project'),
  );
  const own = [...new Set([...used, ...around])];
  // the names of the record that the text may use
  const allowed = own.flatMap(({ payload }) => recordNames(payload));
  const allowedSpans = allowed.flatMap(({ name }) =>
    spansOf(source, name).map((span) => ({ ...span, name })),
  );

  // every skill of the dictionary and of the record, under all its names
  const groups = new Map<string, Set<string>>();
  const canonical = termIndex(skills);
  const named = facts.flatMap(({ payload }) =>
    payload.kind === 'accomplishment'
      ? payload.skills
      : payload.kind === 'skill_claim'
        ? [payload.skill]
        : [],
  );
  for (const name of [...skills.flatMap((s) => [s.canonical, ...s.synonyms]), ...named]) {
    const key = canonical(name);
    groups.set(key, (groups.get(key) ?? new Set()).add(read(name).lower));
  }

  // the skills that the evidence has
  const inEvidence = read(used.flatMap(({ payload }) => textsOf(payload)).join('\n; '));
  const listed = new Set(
    used.flatMap(({ payload }) =>
      payload.kind === 'accomplishment'
        ? payload.skills.map(canonical)
        : payload.kind === 'skill_claim'
          ? [canonical(payload.skill)]
          : [],
    ),
  );
  const has = (key: string, group: ReadonlySet<string>) =>
    listed.has(key) || [...group].some((name) => skillSpans(inEvidence, name).length > 0);
  // "at", "for" and "joined" lead to an employer or a school
  const afterCue = (start: number) =>
    /\b(?:at|for|joined) $/.test(lower.slice(Math.max(0, start - 8), start));
  // where the text names such a skill
  const shownSkills = [...groups]
    .filter(([key, group]) => has(key, group))
    .flatMap(([, group]) => [...group].flatMap((name) => skillSpans(source, name)));
  // the "Google" of "Google Cloud" is no employer
  const ownSkills = shownSkills.filter(({ start }) => !afterCue(start));

  // the numbers: what a result, a name or a compound holds is masked
  const phrases = new Set([
    ...accomplishments
      .flatMap(({ metrics }) => metrics.flatMap(wordingsOf))
      .map((wording) => read(wording).lower),
    ...accomplishments
      .flatMap(partsOf)
      .flatMap((part) => numbersIn(read(part).lower))
      .filter(isCompound),
  ]);
  const names = [...allowedSpans, ...shownSkills].filter(
    ({ start, end }) => numbersIn(lower.slice(start, end)).length > 0,
  );
  // the job titles of the evidence
  const titles = own.flatMap(({ payload }) =>
    payload.kind === 'employment' && payload.title !== null ? [read(payload.title).lower] : [],
  );
  // the professional months of the evidence, for a skill only of the facts that name it
  const length = lengthOfExperience(lower, titles, groups);
  const counted =
    length && length.skill !== null
      ? [...backingSkill(facts, length.skill, skills)].filter((id) => evidence.has(id))
      : [...evidence.keys()];
  const shown =
    length !== null && monthsBackedBy(facts, new Set(counted), now).professional >= length.months;
  const rest = masked(
    source,
    [...[...phrases].flatMap((phrase) => [...placesOf(lower, phrase)]), ...names],
    shown ? length.number : null,
  );
  for (const quote of numbersIn(rest)) {
    results.push(
      problem(
        'number_unsupported',
        quote,
        `"${quote}" stands in no wording of a cited result. A number is written as a result words it, or in "N years of experience" at the start of the text when the dates show it.`,
      ),
    );
  }

  // names of the record
  const mine = new Set(allowed.map(({ name }) => name));
  const seen = new Set<string>();
  for (const { name, written } of facts.flatMap(({ payload }) => recordNames(payload))) {
    if (mine.has(name) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    const used = spansOf(source, name).find(
      (span) =>
        // one word, such as "Engineer", is the name only when it is written like one
        (name.includes(' ') || !capital(written[0]) || capital(text[span.start])) &&
        ![...allowedSpans, ...ownSkills].some((outer) => within(span, outer)),
    );
    if (used) {
      const quote = text.slice(used.start, used.end);
      results.push(problem('name_mismatch', quote, `The supporting facts don't name "${quote}".`));
    }
  }

  // skills
  // "at Oracle" and "AWS Certified Developer" name an employer or a certificate, not a skill
  const isName = (span: Span) =>
    allowedSpans.some(
      (outer) => within(span, outer) && (outer.name.includes(' ') || afterCue(outer.start)),
    );
  for (const [key, group] of groups) {
    // the "SQL" of a "SQL Server" that the evidence shows is no claim of its own
    const claim = [...group]
      .flatMap((name) => skillSpans(source, name))
      .find((span) => !isName(span) && !shownSkills.some((outer) => within(span, outer)));
    if (claim && !has(key, group)) {
      const quote = text.slice(claim.start, claim.end);
      results.push(
        problem('skill_unsupported', quote, `The supporting facts don't show "${quote}".`),
      );
    }
  }

  // stronger wording than the facts use
  const written = used.flatMap(({ payload }) =>
    payload.kind === 'accomplishment'
      ? saidBy(payload)
      : payload.kind === 'skill_claim'
        ? [payload.detail ?? '']
        : [],
  );
  const titled = new Set(
    TITLED.filter(([title]) => titles.some((held) => title.test(held))).flatMap(([, v]) => v),
  );
  for (const [verb, forms] of Object.entries(VERBS)) {
    const claim = forms.exec(lower);
    if (claim && !titled.has(verb) && !written.some((part) => forms.test(read(part).lower))) {
      const quote = text.slice(claim.index, claim.index + claim[0].length);
      results.push(
        problem('strong_verb', quote, `The supporting facts don't say "${quote}" or the like.`),
      );
    }
  }
  return once();
}

// Where a unit stands says whose work it is, which checkUnit isn't told. Under the entry of a job, a school
// or a project, a cited fact of another one is not its evidence, and neither is work that names none. An
// entry that stands for none of them takes any fact.
export function checkPlacement(
  unit: Unit,
  { containerId }: Pick<ResumeEntry, 'containerId'>,
  facts: ApprovedFact[],
): CodeCheckResult[] {
  const cited = new Set(unit.supportingFactRevisionIds);
  const elsewhere =
    containerId !== null &&
    facts.some(
      (fact) =>
        cited.has(fact.revisionId) &&
        fact.containerId !== containerId &&
        (fact.containerId !== null || fact.payload.kind === 'accomplishment'),
    );
  return elsewhere
    ? [
        problem(
          'evidence_invalid',
          null,
          'A supporting fact belongs elsewhere than the entry that this text stands under.',
        ),
      ]
    : [];
}

// The title, organisation and dates of the entry that stands for a job, a school or a project, and a project's
// link
export function entryHeading(
  payload: FactPayload,
): Pick<ResumeEntry, 'title' | 'org' | 'dates' | 'url'> | null {
  if (payload.kind === 'employment') {
    return { title: payload.title, org: payload.employer, dates: payload.period };
  }
  if (payload.kind === 'education') {
    const title = [payload.credential, payload.field].filter((part) => part !== null).join(', ');
    return { title: title || null, org: payload.institution, dates: payload.period };
  }
  if (payload.kind === 'project') {
    return { title: payload.name, org: null, dates: payload.period, url: payload.url };
  }
  return null;
}

const sameDates = (a: ResumeEntry['dates'], b: ResumeEntry['dates']) =>
  (a?.start ?? null) === (b?.start ?? null) && (a?.end ?? null) === (b?.end ?? null);

export function checkEntry(entry: ResumeEntry, facts: ApprovedFact[]): CodeCheckResult[] {
  const headings = facts
    .filter(({ containerId }) => containerId !== null && containerId === entry.containerId)
    .flatMap(({ payload }) => entryHeading(payload) ?? []);
  // what differs from each heading that the record gives; without one, nothing may be said
  const differences = (headings.length > 0 ? headings : [{ title: null, org: null, dates: null }])
    .map((heading) => [
      ...(entry.title === heading.title ? [] : [{ part: 'title', quote: entry.title }]),
      ...(entry.org === heading.org ? [] : [{ part: 'organisation', quote: entry.org }]),
      ...(sameDates(entry.dates, heading.dates)
        ? []
        : [
            {
              part: 'dates',
              quote: entry.dates && `${entry.dates.start ?? '?'} to ${entry.dates.end ?? '?'}`,
            },
          ]),
      ...((entry.url ?? null) === (heading.url ?? null)
        ? []
        : [{ part: 'link', quote: entry.url ?? null }]),
    ])
    .sort((a, b) => a.length - b.length);
  return differences[0]!.map(({ part, quote }) =>
    problem('name_mismatch', quote, `The ${part} is not that of the approved fact.`),
  );
}
