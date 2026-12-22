import type { Score } from '@resumetailor/shared';
import { runText, scoreLine, scoreParts, STATUS_WORDS } from './score-text';

const score = (change: Partial<Score> = {}): Score => ({
  eligibility: 'eligible',
  fit: 78,
  completeness: 60,
  lowConfidence: false,
  rankingScore: 46.8,
  state: 'assessed',
  unknownCount: 5,
  ...change,
});

describe('scoreLine', () => {
  it('words the three results', () => {
    expect(scoreLine(score())).toBe('Eligible · Fit 78 · 60% assessed (5 unknowns)');
    expect(scoreLine(score({ eligibility: 'ineligible', unknownCount: 1 }))).toBe(
      'Not eligible · Fit 78 · 60% assessed (1 unknown)',
    );
    expect(
      scoreLine(score({ eligibility: 'unconfirmed', completeness: 100, unknownCount: 0 })),
    ).toBe('Eligibility unconfirmed · Fit 78 · 100% assessed');
  });

  it('keeps a fit of 0 apart from no fit', () => {
    expect(scoreLine(score({ fit: 0 }))).toContain('Fit 0 ·');
    const none = score({ fit: null, completeness: 0, state: 'not_assessed', lowConfidence: true });
    expect(scoreLine(none)).toBe('Eligible · Fit — · Not assessed (5 unknowns)');
  });

  it('says why a posting has no fit', () => {
    const base = { fit: null, completeness: 0, lowConfidence: true, unknownCount: 0 };
    expect(scoreLine(score({ ...base, state: 'eligibility_only' }))).toBe(
      'Eligible · Only eligibility is asked for',
    );
    // nothing was found, so nothing is said about eligibility either
    expect(scoreLine(score({ ...base, state: 'no_requirements' }))).toBe('No requirements found');
    expect(scoreLine(null)).toBe('Not analyzed yet');
  });

  it('marks only a fit that has low confidence', () => {
    const low = (value: Score) => scoreParts(value).filter((part) => part.low);
    expect(low(score({ lowConfidence: true }))).toEqual([{ text: 'Fit 78', low: true }]);
    expect(low(score())).toEqual([]);
    expect(low(score({ fit: null, state: 'not_assessed', lowConfidence: true }))).toEqual([]);
  });

  it('words the states of requirements and runs', () => {
    expect(Object.values(STATUS_WORDS)).toEqual(['Met', 'Partly met', 'Unknown', 'Not met']);
    expect(runText('queued')).toBe('Being analyzed');
    expect(runText('running')).toBe('Being analyzed');
    expect(runText('awaiting_user')).toBe('Waits for your decision');
    expect(runText('failed')).toBe('The last analysis did not work');
    expect(runText('cancelled')).toBe('The last analysis was cancelled');
    expect(runText('succeeded')).toBeNull();
  });
});
