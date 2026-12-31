import {
  type ApplicationResponse,
  type ItemStatus,
  type Requirement,
  type RequirementPlace,
} from '@resumetailor/shared';
import type { factText } from '../facts/fact-text';
import { STATUS_WORDS } from './score-text';

// The version of a fact that shows a requirement, as the rows word it
export type Evidence = { id: string; text: ReturnType<typeof factText> | null; retired: boolean };

// One requirement as a row shows it, in whichever section it is
export type ItemView = {
  id: string;
  term: string;
  asked: string;
  quotes: string[];
  status: ItemStatus | null;
  reason: string;
  changed: boolean;
  evidence: Evidence[];
  // what the application form got for this application, and what another one got
  answer: boolean | null;
  suggested: boolean | null;
  // for the checklist of the application form
  word: string;
  state: ItemStatus | 'open' | 'none';
  settled: boolean;
  waiting: boolean;
  needed: boolean;
};
export type GroupView = {
  id: string;
  place: RequirementPlace;
  choice: boolean;
  // says which group a menu or a message is about
  name: string;
  items: ItemView[];
};

// where a group can be, as "Move to …" and the message after it say
export const PLACE_WORDS: Record<RequirementPlace, string> = {
  resume: 'the resume requirements',
  form: 'the application form',
  assumed: 'taken as given',
};

const isQuoted = ({ sourceQuotes }: Requirement) => sourceQuotes.length > 0;
const isHard = (item: Requirement) => isQuoted(item) && item.hard;

export function groupViews(
  data: ApplicationResponse | null,
  evidence: (revisionId: string) => Evidence,
): GroupView[] {
  const assessed = new Map(data?.items.map((item) => [item.itemId, item]));
  const forms = new Map(data?.formAnswers.map((given) => [given.itemId, given]));
  const status = ({ id }: Requirement) => assessed.get(id)?.status ?? null;
  return (data?.analysis?.groups ?? []).map(({ id, mode, items, sorted }) => {
    const choice = mode === 'any_of' && items.length > 1;
    // as the score takes a group of the application form: any side of a choice with a hard one decides
    const firm = (item: Requirement) =>
      isQuoted(item) && (choice ? items.some(isHard) : isHard(item));
    const met = choice && items.some((item) => status(item) === 'met');
    const failed = !choice || items.every((item) => status(item) === 'not_met_confirmed');
    return {
      id,
      // as `placeOf` of the shared package, of which the web imports types only
      place: sorted?.place ?? 'resume',
      choice,
      name: items.map(({ term }) => term).join(choice ? ' or ' : ' and '),
      items: items.map((requirement): ItemView => {
        const assessment = assessed.get(requirement.id);
        const now = status(requirement);
        const answer = forms.get(requirement.id)?.answer ?? null;
        const known = now !== null && now !== 'unknown' ? now : null;
        const settled = answer !== null || known !== null;
        const waiting = !settled && now === 'unknown' && firm(requirement) && !met;
        return {
          id: requirement.id,
          term: requirement.term,
          // a side of a choice without a quote is not said to be asked for
          asked: !isQuoted(requirement)
            ? 'Not found in the posting'
            : requirement.importance === 'required'
              ? 'Required'
              : 'Preferred',
          quotes: requirement.sourceQuotes,
          status: now,
          reason: assessment?.reason ?? '',
          changed: data?.changedEvidence.includes(requirement.id) ?? false,
          evidence: (assessment?.evidence ?? []).map(evidence),
          answer,
          suggested: forms.get(requirement.id)?.suggested ?? null,
          word:
            answer !== null
              ? answer
                ? 'Yes'
                : 'No'
              : known
                ? STATUS_WORDS[known]
                : isQuoted(requirement)
                  ? 'Not answered'
                  : '',
          state:
            answer !== null
              ? answer
                ? 'met'
                : 'not_met_confirmed'
              : (known ?? (waiting ? 'open' : 'none')),
          settled,
          waiting,
          needed:
            now === 'not_met_confirmed' &&
            firm(requirement) &&
            failed &&
            data?.score?.eligibility === 'ineligible',
        };
      }),
    };
  });
}
