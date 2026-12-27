// What still stands against each unit of a draft: the code checks, worked out now, and what the second
// model said of exactly this text against exactly these facts. Both the draft that is read and the approval
// of a unit come from here.
import { createHash } from 'node:crypto';
import type {
  Claim,
  ClaimResponse,
  CodeCheckResult,
  ResumeDocument,
  ResumeEntry,
  TruthProblem,
  Unit,
} from '@resumetailor/shared';
import { and, eq, inArray } from 'drizzle-orm';
import stringify from 'safe-stable-stringify';
import { UNSPACED } from '../common/unspaced.js';
import type { Tx } from '../db/client.js';
import { unitValidation } from '../db/schema/documents.js';
import { skill } from '../db/schema/facts.js';
import { modelConfig, modelConfigRevision, taskModel } from '../db/schema/models.js';
import { entriesIn, holding } from '../drafts/entries.js';
import type { ApprovedFact, FactService } from '../facts/facts.service.js';
import type { TruthCheckInput } from '../llm/tasks/truth-check.js';
import { shownToModel } from '../scoring/comparison.js';
import { monthNow } from '../scoring/experience.js';
import type { SkillEntry } from '../scoring/terms.js';
import { checkEntry, checkPlacement, checkUnit } from './code-checks.js';

// the task that writes drafts, whose model should not be the one that checks them
const WRITER_TASK = 'tailor_entry';

export type ValidationRow = typeof unitValidation.$inferSelect;

// Words that join a sentence and say nothing of their own, so a claim may leave them out
const JOINING = new Set('a an and as at by for from in into of on or s the to with'.split(' '));
// With their marks, without which two words of some scripts are one. A script that puts no spaces between
// words is taken letter by letter, so that claims can part it anywhere.
const WORD = new RegExp(
  `${UNSPACED.source}\\p{M}*|(?:(?!${UNSPACED.source})[\\p{L}\\p{M}\\p{N}])+`,
  'gu',
);
const wordsOf = (text: string): string[] => text.normalize('NFKC').toLowerCase().match(WORD) ?? [];

// The claims that the checker gave, with one more for the words that they left out; null when they share no
// word with the line, and so are not about it. This sees words only: it can't tell whether a claim judged its
// words rightly, whether a qualifier was judged apart from what it qualifies, or whether each use of a word
// that the line repeats was claimed.
export function accountFor(line: string, claims: Claim[]): Claim[] | null {
  const claimed = new Set(claims.flatMap(({ text }) => wordsOf(text)));
  const words = [...new Set(wordsOf(line))];
  const telling = words.filter((word) => !JOINING.has(word));
  // a line of joining words only, such as a language that is named "AS", says something with them
  const said = telling.length > 0 ? telling : words;
  const left = said.filter((word) => !claimed.has(word));
  if (left.length === said.length) {
    return null;
  }
  if (left.length === 0) {
    return claims;
  }
  return [
    ...claims,
    {
      text: left.join(' '),
      status: 'unsupported',
      factRevisionIds: [],
      unknownFact: false,
      explanation: 'The checker said nothing about these words.',
    },
  ];
}

// the fact revisions that a unit cites, in the order that the checker's labels count them
export const citedBy = (unit: Unit): string[] => [...new Set(unit.supportingFactRevisionIds)];

// What the checker is given of a unit: its text, the facts that it cites and the title of its job. Null when it
// cites no fact, or one that is not in use: then only an edit helps, whatever the checker would say.
function checkerInput(
  unit: Unit,
  entry: ResumeEntry,
  facts: ApprovedFact[],
  now: Date,
): TruthCheckInput | null {
  const inUse = new Map(holding(facts, now).map((fact) => [fact.revisionId, fact.payload]));
  const cited = citedBy(unit).map((id) => inUse.get(id));
  if (cited.length === 0 || cited.includes(undefined)) {
    return null;
  }
  // the entry of a job has the id of the fact that heads it
  const job = facts.find(({ factId }) => factId === entry.id)?.payload;
  const today = monthNow(now);
  return {
    line: unit.text,
    jobTitle: job?.kind === 'employment' ? job.title : null,
    facts: cited.map((payload, at) => ({
      ref: `F${at + 1}`,
      payload: shownToModel(payload!, today),
    })),
  };
}

const rowOf = (rows: ValidationRow[], unit: Unit) =>
  rows.find((row) => row.unitId === unit.id && row.unitRevision === unit.revision);

// What there is to check of a unit, and what a check of exactly that found
function verification(
  unit: Unit,
  entry: ResumeEntry,
  facts: ApprovedFact[],
  rows: ValidationRow[],
  now: Date,
) {
  const input = checkerInput(unit, entry, facts, now);
  const inputSha256 = input && createHash('sha256').update(stringify(input)).digest('hex');
  const row = rowOf(rows, unit);
  const stored = row?.verifierClaims;
  const fresh = !!stored && stored.inputSha256 === inputSha256;
  return {
    input,
    inputSha256,
    row,
    fresh,
    claims: fresh ? accountFor(unit.text, stored.claims) : null,
  };
}

export type PendingCheck = {
  entry: ResumeEntry;
  unit: Unit;
  input: TruthCheckInput;
  inputSha256: string;
  // the checker was asked this before and its answer was of no use, so it must not come from the cache
  again: boolean;
  // one for each thing to be asked
  key: string;
};

// The units that the checker has still to read
export function pendingChecks(
  document: ResumeDocument,
  facts: ApprovedFact[],
  rows: ValidationRow[],
  now: Date,
): PendingCheck[] {
  return entriesIn(document).flatMap((entry) =>
    entry.units.flatMap((unit) => {
      const { input, inputSha256, fresh, claims } = verification(unit, entry, facts, rows, now);
      return input && claims === null
        ? [
            {
              entry,
              unit,
              input,
              inputSha256: inputSha256!,
              again: fresh,
              key: `${unit.id}:${unit.revision}:${inputSha256}`,
            },
          ]
        : [];
    }),
  );
}

// The code checks of a unit where it stands, with `more` facts as evidence beside those that it cites
export function codeChecks(
  unit: Unit,
  entry: ResumeEntry,
  facts: ApprovedFact[],
  skills: SkillEntry[],
  more: string[],
  now: Date,
): CodeCheckResult[] {
  const checked =
    more.length === 0
      ? unit
      : { ...unit, supportingFactRevisionIds: [...new Set([...citedBy(unit), ...more])] };
  return [...checkUnit(checked, facts, skills, now), ...checkPlacement(checked, entry, facts)];
}

export const asProblem = ({ code, quote, message }: CodeCheckResult): TruthProblem => ({
  code,
  quote,
  message,
});

const claimProblem = ({ text, status }: Claim): TruthProblem => ({
  code: 'claim_flagged',
  quote: text,
  message:
    status === 'supported'
      ? `The checker says that “${text}” is shown, but not by which facts of this text.`
      : `The checker finds “${text}” ${status}.`,
});

function notChecked(input: TruthCheckInput | null, fresh: boolean): TruthProblem {
  const message = !input
    ? 'This text cites no fact, or one that is not in use, so it can’t be checked.'
    : fresh
      ? 'The checker’s answer was not about this text. Check the draft again.'
      : 'The second model has not checked this text against its facts yet.';
  return { code: 'not_checked', quote: null, message };
}

function assessUnit(
  unit: Unit,
  entry: ResumeEntry,
  heading: CodeCheckResult[],
  facts: ApprovedFact[],
  skills: SkillEntry[],
  rows: ValidationRow[],
  now: Date,
) {
  const found = verification(unit, entry, facts, rows, now);
  const inUse = new Set(holding(facts, now).map(({ revisionId }) => revisionId));
  // a clearing is about a claim of this check, and counts only while its evidence is in use
  const clearings =
    found.claims === null
      ? []
      : (found.row!.clearingEvidence ?? []).filter((c) => inUse.has(c.factRevisionId));
  const checks = codeChecks(
    unit,
    entry,
    facts,
    skills,
    clearings.map((c) => c.factRevisionId),
    now,
  );
  const claims: ClaimResponse[] | null =
    found.claims?.map((claim, at) => {
      const cleared = clearings.find((c) => c.claim === at);
      const doubted =
        claim.status !== 'supported' || claim.factRevisionIds.length === 0 || claim.unknownFact;
      return {
        ...claim,
        flagged: doubted && !cleared,
        clearedBy: cleared
          ? { factRevisionId: cleared.factRevisionId, metricId: cleared.metricId }
          : null,
      };
    }) ?? null;
  const problems = [
    ...[...checks, ...heading].filter(({ severity }) => severity === 'error').map(asProblem),
    ...(claims === null
      ? [notChecked(found.input, found.fresh)]
      : claims.filter(({ flagged }) => flagged).map(claimProblem)),
  ];
  return {
    unit,
    entry,
    row: found.row,
    checks,
    claims,
    problems,
    // an approval counts only while nothing stands against the unit
    approvedAt: problems.length === 0 ? (found.row?.approvedAt ?? null) : null,
  };
}
export type AssessedUnit = ReturnType<typeof assessUnit>;

// Each entry with what differs in its heading and what stands against each of its units
export function assessDraft(
  document: ResumeDocument,
  facts: ApprovedFact[],
  skills: SkillEntry[],
  rows: ValidationRow[],
  now: Date,
) {
  const heads = holding(facts, now);
  return entriesIn(document).map((entry) => {
    // against its own fact: another title of the same job doesn't make it right
    const heading = checkEntry(
      entry,
      heads.filter(({ factId }) => factId === entry.id),
    );
    return {
      entry,
      heading,
      units: entry.units.map((unit) => assessUnit(unit, entry, heading, facts, skills, rows, now)),
    };
  });
}

export type Unresolved = { entryId: string; unitId: string | null; problems: TruthProblem[] };

const NOT_APPROVED: TruthProblem = {
  code: 'not_approved',
  quote: null,
  message: 'You have not approved this text.',
};

// What stops a draft from being finished: the headings that differ from the record, and every unit that is
// not approved
export function openItems(entries: ReturnType<typeof assessDraft>): Unresolved[] {
  return entries.flatMap(({ entry, heading, units }) => [
    ...(heading.length > 0
      ? [{ entryId: entry.id, unitId: null, problems: heading.map(asProblem) }]
      : []),
    ...units
      .filter(({ approvedAt }) => approvedAt === null)
      .map(({ unit, problems }) => ({
        entryId: entry.id,
        unitId: unit.id,
        problems: problems.length > 0 ? problems : [NOT_APPROVED],
      })),
  ]);
}

// assessDraft with the facts, skills and stored checks as `tx` sees them
export async function readAssessment(
  tx: Tx,
  factService: FactService,
  { id, document }: { id: string; document: ResumeDocument },
) {
  const facts = await factService.approvedFacts(tx);
  const skills = await tx.select().from(skill);
  const rows = await tx.select().from(unitValidation).where(eq(unitValidation.draftId, id));
  const now = new Date();
  return { facts, skills, rows, now, entries: assessDraft(document, facts, skills, rows, now) };
}

// Of the model revisions that checked the rows, those of the model that is set to write drafts
export async function writerAmongCheckers(tx: Tx, rows: ValidationRow[]): Promise<Set<string>> {
  const [writer] = await tx
    .select({ modelId: modelConfigRevision.modelId })
    .from(taskModel)
    .innerJoin(modelConfig, eq(modelConfig.id, taskModel.modelConfigId))
    .innerJoin(modelConfigRevision, eq(modelConfigRevision.id, modelConfig.currentRevisionId))
    .where(eq(taskModel.taskName, WRITER_TASK));
  const used = rows.map((row) => row.validatorVersions.modelConfigRevisionId);
  if (!writer || used.length === 0) {
    return new Set();
  }
  const same = await tx
    .select({ id: modelConfigRevision.id })
    .from(modelConfigRevision)
    .where(
      and(inArray(modelConfigRevision.id, used), eq(modelConfigRevision.modelId, writer.modelId)),
    );
  return new Set(same.map((row) => row.id));
}
