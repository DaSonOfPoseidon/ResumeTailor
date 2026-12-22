import type { Eligibility, ItemStatus, RunResponse, Score } from '@resumetailor/shared';

const ELIGIBILITY: Record<Eligibility, string> = {
  eligible: 'Eligible',
  unconfirmed: 'Eligibility unconfirmed',
  ineligible: 'Not eligible',
};

export const STATUS_WORDS: Record<ItemStatus, string> = {
  met: 'Met',
  partial: 'Partly met',
  unknown: 'Unknown',
  not_met_confirmed: 'Not met',
};

// `low` marks a fit that rests on too little
export type ScorePart = { text: string; low?: true };

// Words a score. The API calculates every number.
export function scoreParts(score: Score | null): ScorePart[] {
  if (score === null) {
    return [{ text: 'Not analyzed yet' }];
  }
  if (score.state === 'no_requirements') {
    return [{ text: 'No requirements found' }];
  }
  const { fit, completeness, unknownCount: n } = score;
  const unknowns = n === 0 ? '' : ` (${n} ${n === 1 ? 'unknown' : 'unknowns'})`;
  const eligibility = { text: ELIGIBILITY[score.eligibility] };
  if (score.state === 'eligibility_only') {
    return [eligibility, { text: `Only eligibility is asked for${unknowns}` }];
  }
  if (fit === null) {
    return [eligibility, { text: 'Fit —' }, { text: `Not assessed${unknowns}` }];
  }
  return [
    eligibility,
    { text: `Fit ${fit}`, ...(score.lowConfidence ? { low: true as const } : {}) },
    { text: `${completeness}% assessed${unknowns}` },
  ];
}

export const scoreLine = (score: Score | null) =>
  scoreParts(score)
    .map(({ text }) => text)
    .join(' · ');

// What the newest run of an application says beside its score; a finished one says nothing
export function runText(status: RunResponse['status']): string | null {
  switch (status) {
    case 'queued':
    case 'running':
      return 'Being analyzed';
    case 'awaiting_user':
      return 'Waits for your decision';
    case 'failed':
      return 'The last analysis did not work';
    case 'cancelled':
      return 'The last analysis was cancelled';
    case 'succeeded':
      return null;
  }
}
