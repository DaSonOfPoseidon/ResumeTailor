// The code checks of one unit of a resume's text against the approved facts that are given as its evidence.
// A false error can be put right: the user rewords the text or adds the metric to the fact. A false pass is
// worse, though the separate verifier and the user's approval come after it. So in doubt an error is reported,
// except where ordinary resume text would be blocked all the time.
// Limits: the text is read as English; a rare phrasing can give a false error; and a technology or a name that
// neither the dictionary nor the record knows is left to the verifier.
// The only length of time that needs no metric is one of the user's experience. It starts its sentence, also
// after "With" or "Over", or follows "<a job title of the evidence> with" there, so that "Mentored engineers
// with 8 years of experience" needs a metric. From the number on it has this closed form:
//   N years|months [of] [professional, hands-on, ...] [skills] experience [in|with|using skills]
// and then the phrase ends: the text ends, or "." or ";" follows. After a comma, ":", a bracket or a dash there
// may only be a list of skills, with or without "in", "with", "using", "including" or "mainly". So "8 years of
// experience building web applications", "..., working in payments", "... in software development" and "for 7
// years" need a metric on a fact, as any other number does. The way out is that metric, or to end the phrase:
// "8 years of experience. Builds web applications."
import type {
  CodeCheckCode,
  CodeCheckResult,
  FactPayload,
  Metric,
  ResumeEntry,
  Unit,
} from '@resumetailor/shared';
import { findWhole, lowered, tidy } from '../common/words.js';
import type { ApprovedFact } from '../facts/facts.service.js';
import { backingSkill, monthNow, monthOf, monthsBackedBy } from '../scoring/experience.js';
import { isValid } from '../scoring/settle.js';
import { type SkillEntry, termIndex } from '../scoring/terms.js';
import { type Amount, findAmounts, isAmountWord, matchesMetric } from './numbers.js';

// A text in the two forms that are searched: as written and in lower case, position by position
type Text = { text: string; lower: string };
const read = (raw: string): Text => {
  const text = tidy(raw);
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

// The words of a fact
function textsOf(payload: FactPayload): (string | null)[] {
  switch (payload.kind) {
    case 'employment':
      return [payload.title];
    case 'accomplishment':
      return [payload.text, ...payload.skills];
    case 'skill_claim':
      return [payload.skill, payload.detail];
    case 'education':
      return [payload.credential, payload.field];
    case 'certification':
      return [payload.name];
    case 'eligibility':
      return [payload.statement];
  }
}

// The employers, schools, job titles, degrees and certifications of the record
function recordNames(payload: FactPayload): Name[] {
  const written =
    payload.kind === 'employment'
      ? [payload.employer, payload.title]
      : payload.kind === 'education'
        ? [payload.institution, payload.credential]
        : payload.kind === 'certification'
          ? [payload.name]
          : [];
  return written
    .filter((name) => name !== null)
    .flatMap((name) => {
      const full = tidy(name);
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
    'access assembly c chef d dart excel express flask go helm hive julia less make node notion outlook ' +
    'pig processing puppet r react rest ruby rust salt sass sketch slack snowflake spark spring storm ' +
    'swift teams unity unreal word'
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

// Words that say which way something went
const UP =
  /^(?:increas\w*|grow\w*|grew|rais(?:e|ed|es|ing)|boost\w*|lift\w*|expand\w*|add(?:ed|ing|s)?|rose|rising|rises?|gain\w*|higher|more|longer|larger|bigger|greater|doubl\w*|tripl\w*|quadrupl\w*)$/;
const DOWN =
  /^(?:cut(?:s|ting)?|reduc\w*|decreas\w*|lower\w*|drop\w*|sav(?:e|ed|es|ing|ings)|shr[aiu]nk\w*|trim\w*|slash\w*|fell|fall(?:s|ing)?|less|fewer|shorten\w*|shorter|smaller|leaner|shav\w*|eliminat\w*|halv\w*|declin\w*)$/;
// words that claim a change without saying which way
const CHANGE =
  /^(?:improv\w*|optimi[sz]\w*|sped|speed(?:s|ing)?|accelerat\w*|faster|slower|quicker|better|cheaper|chang\w*|scal(?:e|ed|es|ing))$/;
const HEDGE = '(?:(?:over|about|around|nearly|almost|roughly|more than|up to|an estimated) )?';
const CHANGE_NOUN =
  '(?:reduction|increase|decrease|improvement|growth|drop|boost|gain|cut|rise|decline|saving)s?';
const COMPARED = new RegExp(
  `^ ?(?:${CHANGE_NOUN}|faster|more|less|fewer|higher|lower|better|quicker|cheaper|shorter|longer|larger|smaller|bigger|greater)\\b`,
);
// "used by 5,000" says who, not by how much
const BY = new RegExp(
  `(?:(?<!\\b(?:used|trusted|adopted|loved|read|viewed|visited|played) )\\bby|\\b${CHANGE_NOUN} of) ${HEDGE}$`,
);
const UP_OR_DOWN = new RegExp(`\\b(up|down) (?:by )?${HEDGE}$`);
// "to 30%" states where something ended up, but "led to 30% faster pages" doesn't
const ENDED = new RegExp(
  `(?<!\\b(?:up|close|led|due|contributing|leading|thanks|amounted|amounting|translating) )\\b(?:to|at|reach(?:ed|es|ing)?|hit(?:s|ting)?|attain(?:ed|s|ing)?) ${HEDGE}$`,
);

// where something ended up or stayed
const LEVEL = new RegExp(`\\b(?:to|at|under|below|reach(?:ed|es|ing)?|hit(?:s|ting)?) ${HEDGE}$`);
// words that take a number of things away
const REMOVES = /^(?:remov\w*|delet\w*|retir\w*|decommission\w*)$/;
const takesAway = (word: string) => DOWN.test(word) || REMOVES.test(word);

// "cut 1,200 users" and "1,200 users removed" take the amount away, "cut costs for 1,200 users" doesn't
function isTakenAway(before: string, after: string): boolean {
  const words = wordsOf(before);
  const last = words.findLastIndex((word) => UP.test(word) || takesAway(word));
  const between = words.slice(last + 1);
  if (
    last >= 0 &&
    takesAway(words[last]!) &&
    between.length <= 4 &&
    !between.some((word) => /^(?:for|of|across|in|on|with|to|at|from|among|and)$/.test(word))
  ) {
    return true;
  }
  const following = after.split(
    /[,;(]|\b(?:and|with|for|to|by|in|on|at|while|from|of|after|before|during|without|using)\b/,
  )[0]!;
  return wordsOf(following).slice(0, 4).some(takesAway);
}

// a resume rarely boasts of these, and they are the opposite of an improvement
const WORSE = /^ ?(?:slower|worse|costlier|pricier)\b/;
const SPEEDY =
  /(?:time|latenc|speed|throughput|duration|delay|performance|load|response|render|startup|boot|turnaround|cycle|deploy|build|quer|release|run|pipeline|process|fps|frame)/;
const PRICED = /(?:cost|spend|price|bill|expense|budget|fee)/;

// "faster" speaks of a time or a speed, and "cheaper" of a price
function comparesRightly(before: string, after: string, { metric, about }: Backed): boolean {
  if (WORSE.test(after)) {
    return false;
  }
  const priced = PRICED.test(about.lower);
  if (/^ ?cheaper\b/.test(after)) {
    return priced;
  }
  if (!/^ ?(?:faster|quicker)\b/.test(after) && !/\b(?:sped|speed|speeding) up\b/.test(before)) {
    return true;
  }
  const timed = /^(?:ms|milliseconds?|s|seconds?|min|minutes?|h|hours?|days?)$/i.test(
    metric.unit ?? '',
  );
  return !priced && (timed || SPEEDY.test(about.lower));
}

// Where one statement ends and the next may begin
const HARD = /[;!?]|\.(?= |$)/g;
const SOFT = /,(?= )| - |\b(?:and|while|whilst|but|whereas|plus|then)\b/g;

type Clauses = (amount: Amount, previous: Amount | undefined, next: Amount | undefined) => Span;

// The part of the text that an amount belongs to, at most 200 characters to each side
function clausesOf(lower: string): Clauses {
  const hard = [...lower.matchAll(HARD)].map(({ index }) => index);
  const soft = [...lower.matchAll(SOFT)].map((found) => {
    const rest = lower.slice(found.index + found[0].length, found.index + found[0].length + 40);
    const next = /^ ?(?:(?:also|later|further|\w+ly) )?(\w+)( (?:it|this|them|these|that)\b)?/.exec(
      rest,
    );
    const word = next?.[1] ?? '';
    return {
      at: found.index,
      // ", from 500ms" goes on with what was said
      joins: /^ (?:from|to|by|or|a|an|in|for|at|with|which|resulting|reaching)\b/.test(rest),
      // "and improved ...", "while ..." start something else, but "cutting it" doesn't
      splits:
        /^(?:while|whilst|whereas|but)$/.test(found[0]) ||
        (!next?.[2] && (UP.test(word) || DOWN.test(word) || /\wed$/.test(word))),
    };
  });
  // the first index whose position is not before `at`
  const search = <T>(items: T[], at: number, position: (item: T) => number) => {
    let low = 0;
    let high = items.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (position(items[middle]!) < at) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  };

  return (amount, previous, next) => {
    let start = Math.max(0, amount.start - 200);
    let end = Math.min(lower.length, amount.end + 200);
    start = Math.max(start, (hard[search(hard, amount.start, (at) => at) - 1] ?? -1) + 1);
    end = Math.min(end, hard[search(hard, amount.end, (at) => at)] ?? end);
    const splits = (boundary: (typeof soft)[number], other: boolean) =>
      boundary.splits || (other && !boundary.joins);
    for (let index = search(soft, amount.start, ({ at }) => at) - 1; index >= 0; index -= 1) {
      const boundary = soft[index]!;
      if (boundary.at < start) {
        break;
      }
      if (splits(boundary, previous !== undefined && boundary.at >= previous.end)) {
        start = boundary.at;
        break;
      }
    }
    for (let index = search(soft, amount.end, ({ at }) => at); index < soft.length; index += 1) {
      const boundary = soft[index]!;
      if (boundary.at >= end) {
        break;
      }
      if (splits(boundary, next !== undefined && boundary.at < next.start)) {
        end = boundary.at;
        break;
      }
    }
    return { start, end };
  };
}

const wordsOf = (text: string) => text.match(/[\p{L}\p{N}+#]+/gu) ?? [];
// "loading" and "loads", "release" and "released" have one stem
const stem = (word: string) =>
  word.length <= 3
    ? word
    : word
        .replace(/ies$/, 'y')
        .replace(/(?:ings?|ments?|ed|es|s)$/, '')
        .replace(/e$/, '');
// words that any sentence may share with another
const STOP = new Set(
  (
    'a all an and are at be been by did do for from get got had has have help helped in is it its made make ' +
    'of on or our per than that the these this those to use used using was were with'
  ).split(' '),
);
// words that many things are measured in say nothing about what was measured
const GENERIC = new Set(
  (
    'amount annual average count daily day level month monthly new number overall performance rate size ' +
    'speed system time times total value volume week weekly year'
  )
    .split(' ')
    .map(stem),
);
// a word of change says that something changed, not what
const changes = (word: string) => UP.test(word) || DOWN.test(word) || CHANGE.test(word);

type Backed = { spans: Span[]; metric: Metric; about: Text; own: string };

// What the metric measures, as stems. Numbers and units would match the amount itself.
function subjectOf({ metric, about }: Backed): Set<string> {
  const words = wordsOf(about.lower).filter(
    (word) => !STOP.has(word) && !isAmountWord(word) && !changes(word),
  );
  const kept = words.filter((word) => !GENERIC.has(stem(word)));
  // a subject made of common words only is still the subject
  const stems = new Set((kept.length > 0 ? kept : words).map(stem));
  const unit = lowered(metric.unit ?? '');
  // "users" can name what was counted, "percent" or "hours" can't
  if (/^\p{L}{3,}$/u.test(unit) && !isAmountWord(unit) && !GENERIC.has(stem(unit))) {
    stems.add(stem(unit));
  }
  return stems;
}

// Whether the clause says what the metric says: the same thing, going the same way
function saysSame(
  { text, lower }: Text,
  amount: Amount,
  clause: Span,
  backed: Backed,
  groups: string[][],
): boolean {
  const { metric, about } = backed;
  if (!matchesMetric(amount, metric)) {
    return false;
  }
  const before = lower.slice(clause.start, amount.start);
  const after = lower.slice(amount.end, clause.end);
  const said = {
    text: text.slice(clause.start, clause.end),
    lower: lower.slice(clause.start, clause.end),
  };
  const subject = subjectOf(backed);
  const sameThing =
    wordsOf(said.lower).some((word) => subject.has(stem(word))) ||
    groups.some(
      (names) =>
        names.some((name) => skillSpans(about, name).length > 0) &&
        names.some((name) => skillSpans(said, name).length > 0),
    );
  if (!sameThing || !comparesRightly(before, after, backed)) {
    return false;
  }

  // a word of the subject, such as "savings", says nothing about the direction
  const wayOf = (word: string) =>
    subject.has(stem(word))
      ? null
      : UP.test(word)
        ? 'increase'
        : DOWN.test(word)
          ? 'decrease'
          : null;
  const plainly = (part: string) =>
    wordsOf(part.replace(/\b(?:more than|less than|up to|no longer)\b/g, ''));
  const earlier = plainly(before).map(wayOf).filter(Boolean);
  const upOrDown = UP_OR_DOWN.exec(before)?.[1];
  const way = upOrDown
    ? upOrDown === 'up'
      ? 'increase'
      : 'decrease'
    : (earlier.at(-1) ?? plainly(after).map(wayOf).find(Boolean));

  if (metric.direction === 'absolute') {
    const words = plainly(before);
    const last = words.findLastIndex((word) => UP.test(word) || takesAway(word));
    const claimsChange =
      amount.sign !== null ||
      amount.direction !== null ||
      BY.test(before) ||
      COMPARED.test(after) ||
      // unless the fact itself speaks of what was taken away: "300 manual steps removed"
      (!LEVEL.test(before) && !wordsOf(backed.own).some(takesAway) && isTakenAway(before, after)) ||
      // "increased uptime 99.9%"
      ((amount.unit === 'percent' || amount.unit === 'times') &&
        last >= 0 &&
        UP.test(words[last]!) &&
        !words
          .slice(last + 1)
          .some((word) => /^(?:to|at|of|with|from|reach\w*|hit\w*)$/.test(word)));
    return !claimsChange;
  }
  // "achieved 30% coverage" states a level, and the metric is a change
  const claimsChange =
    way !== undefined ||
    amount.sign !== null ||
    amount.direction !== null ||
    amount.unit === 'times' ||
    COMPARED.test(after) ||
    wordsOf(said.lower).some(changes);
  return (
    claimsChange &&
    (way === undefined || way === metric.direction) &&
    !(ENDED.test(before) && !COMPARED.test(after))
  );
}

// Whether the facts' dates hold the date that the text gives. A year alone in a fact could be any of its
// months, so a month is only known to be inside where the year leaves no doubt.
function isDuring(
  date: NonNullable<Amount['date']>,
  facts: readonly ApprovedFact[],
  today: number,
): boolean {
  const wholeYear = date.to - date.from >= 11;
  return facts.some(({ payload }) => {
    // a certificate holds from its issue to its expiry, and that may lie ahead
    const certificate = payload.kind === 'certification';
    const period = certificate
      ? { start: payload.issued, end: payload.expires }
      : 'period' in payload
        ? payload.period
        : null;
    const first = period?.start ?? null;
    const last = period?.end ?? null;
    const start = first ?? (last === 'present' ? null : last);
    // without an end, only the start is known
    const end = last ?? first;
    // a certificate that is evidence still holds
    if (start === null || end === null || (date.ongoing && !certificate && last !== 'present')) {
      return false;
    }
    const from = monthOf(start, wholeYear ? 1 : 12);
    const written = end === 'present' ? today : monthOf(end, wholeYear ? 12 : 1);
    const to = certificate ? written : Math.min(written, today);
    return from <= to && date.from <= to && date.to >= from;
  });
}

// Whether no whole year is missing between the start of a time and its end
function isUnbroken(
  date: NonNullable<Amount['date']>,
  facts: readonly ApprovedFact[],
  today: number,
): boolean {
  // a start that the facts don't cover has its own error
  if (
    date.opens === undefined ||
    !isDuring({ from: date.opens, to: date.opens + 11 }, facts, today)
  ) {
    return true;
  }
  for (let year = Math.floor(date.opens / 12) + 1; year < Math.floor(date.from / 12); year += 1) {
    if (!isDuring({ from: year * 12, to: year * 12 + 11 }, facts, today)) {
      return false;
    }
  }
  return true;
}

// stands for a skill of the dictionary or the record in the text that follows a number
const MASK = '\uE000';
const SKILLS = `${MASK}+(?:(?:, ?(?:(?:and|or) )?| (?:and|or) | ?[/&] ?)${MASK}+)*`;
const QUALIFIER = '(?:professional|work|industry|hands-on|relevant|combined|total)';
// "' of hands-on Go experience with Kubernetes", as it follows "8 years"
const PHRASE = new RegExp(
  `^'? ?(?:of )?(?:${QUALIFIER}(?:,| and)? )*(?:${SKILLS} )?experience(?: (?:in|with|using) ${SKILLS})?`,
);
// only the end of the text, "." or ";" ends the phrase, also after a bracket around the whole of it
const ENDS = /^(?: ?\))?(?:$|\.(?= |$)| ?;)/;
// what may only lead on to a list of skills
const JOINS = /^(?: ?[,:(]| - )/;
const MORE = new RegExp(
  `^ ?(?:(?:and|or|&) )?(?:(?:mainly|including) )?(?:(?:in|with|using) )?${SKILLS}`,
);

// where a sentence ends before the next one, but not at "e.g."
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|vs|approx))[.!?] /;

// Whether the number stands where the length can only be the user's own: at the start of its sentence, or after
// "<a job title of the evidence> with"
function isOwn(lower: string, amount: Amount, titles: readonly string[]): boolean {
  const sentence = lower
    .slice(Math.max(0, amount.start - 500), amount.start)
    .split(SENTENCE_END)
    .at(-1)!;
  // "over" may stand before the number
  const lead = sentence.trimStart().replace(/(^|with )over $/, '$1');
  return lead === '' || lead === 'with ' || titles.some((title) => lead === `${title} with `);
}

// The skills of a length of experience that has the closed form, or null when the number needs a metric
function experienceIn(
  { text, lower }: Text,
  amount: Amount,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
  titles: readonly string[],
): string[] | null {
  if ((amount.unit !== 'year' && amount.unit !== 'month') || !isOwn(lower, amount, titles)) {
    return null;
  }

  // the text after the number with its skills masked; a cut text doesn't end where the cut is
  const cut = amount.end + 200;
  const part = { text: text.slice(amount.end, cut), lower: lower.slice(amount.end, cut) };
  const found = [...groups].flatMap(([key, names]) =>
    [...names].flatMap((name) => skillSpans(part, name)).map((span) => ({ key, ...span })),
  );
  const masked = part.lower.replaceAll(MASK, '?').split('');
  for (const { start, end } of found) {
    masked.fill(MASK, start, end);
  }
  const after = masked.join('') + (lower.length > cut ? '\u2026' : '');

  const phrase = PHRASE.exec(after);
  if (!phrase) {
    return null;
  }
  let rest = after.slice(phrase[0].length);
  while (!ENDS.test(rest)) {
    const join = JOINS.exec(rest)?.[0];
    const more = join === undefined ? null : MORE.exec(rest.slice(join.length));
    if (join === undefined || !more) {
      return null;
    }
    rest = rest.slice(join.length + more[0].length);
    // a bracket that holds skills closes, and then the phrase still has to end
    if (join.trim() === '(') {
      if (!rest.startsWith(')')) {
        return null;
      }
      rest = rest.slice(1);
    }
  }

  // "Spring Boot" is not also "Spring"
  const phraseEnd = after.length - rest.length;
  const skills = found.filter(
    (skill) =>
      skill.start < phraseEnd &&
      !found.some(
        (other) =>
          other.start <= skill.start &&
          other.end >= skill.end &&
          other.end - other.start > skill.end - skill.start,
      ),
  );
  return [...new Set(skills.map(({ key }) => key))];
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
  const source = read(unit.text);
  const { text, lower } = source;
  const today = monthNow(now);

  // 1. the evidence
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
  const backed: Backed[] = [];
  for (const { quote, factRevisionId, metricId } of unit.metricRefs) {
    const fact = evidence.get(factRevisionId);
    const metric =
      fact?.payload.kind === 'accomplishment'
        ? fact.payload.metrics.find(({ id }) => id === metricId)
        : undefined;
    const spans = spansOf(source, lowered(tidy(quote)));
    if (!metric || fact?.payload.kind !== 'accomplishment' || spans.length === 0) {
      const why = metric ? 'is not in the text' : 'has no metric in the supporting facts';
      results.push(problem('evidence_invalid', quote, `The number "${quote}" ${why}.`));
    } else {
      backed.push({
        spans,
        metric,
        about: read(metric.subject ?? fact.payload.text),
        own: lowered(tidy(`${metric.subject ?? ''}; ${fact.payload.text}`)),
      });
    }
  }

  const used = [...evidence.values()];
  // the jobs and schools that the evidence belongs to
  const homes = new Set(used.map(({ containerId }) => containerId).filter((id) => id !== null));
  const around = facts.filter(
    ({ containerId, payload }) =>
      containerId !== null &&
      homes.has(containerId) &&
      (payload.kind === 'employment' || payload.kind === 'education'),
  );
  const own = [...new Set([...used, ...around])];
  // a fact without dates of its own has those of its job or school
  const dated = used.flatMap((fact) =>
    'period' in fact.payload && fact.payload.period
      ? [fact]
      : fact.payload.kind === 'certification'
        ? [fact]
        : around.filter(({ containerId }) => containerId === fact.containerId),
  );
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
    groups.set(key, (groups.get(key) ?? new Set()).add(lowered(tidy(name))));
  }
  const names = [...groups.values()].map((group) => [...group]);

  // 2. and 3. the amounts. The digits of a skill's name are left to the check of the skills.
  const amounts = findAmounts(
    text,
    [...names.flat(), ...own.flatMap(({ payload }) => recordNames(payload).map((n) => n.written))],
    own.flatMap(({ payload }) => textsOf(payload).filter((part) => part !== null)),
  );
  const counted = amounts.filter(({ date }) => !date);
  const clauseOf = clausesOf(lower);
  // the job titles of the evidence
  const titles = own.flatMap(({ payload }) =>
    payload.kind === 'employment' && payload.title !== null
      ? [lowered(tidy(payload.title)).trim()]
      : [],
  );
  // the professional months of the evidence, for a skill only of the facts that name it
  const hasExperience = (amount: Amount, skillsAsked: string[]) => {
    const needed = amount.value * (amount.unit === 'year' ? 12 : 1);
    const asked = skillsAsked.map((skill) => backingSkill(facts, skill, skills));
    return (asked.length > 0 ? asked : [new Set(evidence.keys())]).every((revisions) => {
      const cited = new Set([...revisions].filter((id) => evidence.has(id)));
      return monthsBackedBy(facts, cited, now).professional >= needed;
    });
  };

  // where each ref's quote covers a number
  const covering = amounts.map((): Backed[] => []);
  for (const ref of backed) {
    let index = 0;
    for (const span of ref.spans) {
      while (index < amounts.length && amounts[index]!.from < span.start) {
        index += 1;
      }
      for (let at = index; at < amounts.length && amounts[at]!.to <= span.end; at += 1) {
        covering[at]!.push(ref);
      }
    }
  }

  let order = 0;
  amounts.forEach((amount, index) => {
    const quote = amount.text;
    if (amount.date) {
      if (!isDuring(amount.date, dated, today) || !isUnbroken(amount.date, dated, today)) {
        results.push(
          problem('number_unreferenced', quote, `The supporting facts don't cover "${quote}".`),
        );
      }
      return;
    }
    const previous = counted[order - 1];
    const next = counted[order + 1];
    order += 1;
    const experience = experienceIn(source, amount, groups, titles);
    if (experience && hasExperience(amount, experience)) {
      return;
    }
    const refs = covering[index]!;
    if (refs.length === 0) {
      const length =
        (amount.unit === 'year' || amount.unit === 'month') &&
        /\bexperience\b/.test(lower.slice(amount.end, amount.end + 100));
      const way = length
        ? ' Without one, it passes only as a length of your experience that the dates of the facts show: in a sentence that starts with it (or with "<job title> with") and that ends, or has a full stop, right after "experience" or its skills.'
        : '';
      results.push(
        problem(
          'number_unreferenced',
          quote,
          `No metric of a supporting fact backs "${quote}".${way}`,
        ),
      );
      return;
    }
    const clause = clauseOf(amount, previous, next);
    if (!refs.some((ref) => saysSame(source, amount, clause, ref, names))) {
      results.push(problem('metric_mismatch', quote, `"${quote}" is not what the metric says.`));
    }
  });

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
  // where the text names such a skill: the "Google" of "Google Cloud" is no employer
  const ownSkills = [...groups]
    .filter(([key, group]) => has(key, group))
    .flatMap(([, group]) => [...group].flatMap((name) => skillSpans(source, name)))
    .filter(({ start }) => !afterCue(start));

  // 4. names of the record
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

  // 5. skills
  // "at Oracle" and "AWS Certified Developer" name an employer or a certificate, not a skill
  const isName = (span: Span) =>
    allowedSpans.some(
      (outer) => within(span, outer) && (outer.name.includes(' ') || afterCue(outer.start)),
    );
  for (const [key, group] of groups) {
    const claim = [...group]
      .flatMap((name) => skillSpans(source, name))
      .find((span) => !isName(span));
    if (claim && !has(key, group)) {
      const quote = text.slice(claim.start, claim.end);
      results.push(
        problem('skill_unsupported', quote, `The supporting facts don't show "${quote}".`),
      );
    }
  }

  // 6. stronger wording than the facts use
  const written = used.flatMap(({ payload }) =>
    payload.kind === 'accomplishment'
      ? [payload.text]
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
  // the same number or evidence can be wrong more than once
  return [...new Map(results.map((result) => [JSON.stringify(result), result])).values()];
}

// The title, organisation and dates of the entry that stands for a job or a school
export function entryHeading(
  payload: FactPayload,
): Pick<ResumeEntry, 'title' | 'org' | 'dates'> | null {
  if (payload.kind === 'employment') {
    return { title: payload.title, org: payload.employer, dates: payload.period };
  }
  if (payload.kind === 'education') {
    const title = [payload.credential, payload.field].filter((part) => part !== null).join(', ');
    return { title: title || null, org: payload.institution, dates: payload.period };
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
    ])
    .sort((a, b) => a.length - b.length);
  return differences[0]!.map(({ part, quote }) =>
    problem('name_mismatch', quote, `The ${part} is not that of the approved fact.`),
  );
}
