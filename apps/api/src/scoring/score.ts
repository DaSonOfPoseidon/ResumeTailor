import {
  type Eligibility,
  type GroupMode,
  type ItemStatus,
  placeOf,
  type PostingAnalysis,
  type Requirement,
  type RequirementGroup,
  type Score,
  type ScoringWeights,
} from '@resumetailor/shared';

export function groupStatus(mode: GroupMode, statuses: readonly ItemStatus[]): ItemStatus {
  const every = (status: ItemStatus) => statuses.every((s) => s === status);
  const some = (status: ItemStatus) => statuses.includes(status);
  if (mode === 'any_of') {
    if (some('met')) return 'met';
    if (some('partial')) return 'partial';
    return every('not_met_confirmed') ? 'not_met_confirmed' : 'unknown';
  }
  if (every('met')) return 'met';
  if (some('not_met_confirmed')) return 'not_met_confirmed';
  return some('unknown') ? 'unknown' : 'partial';
}

// A side of a choice without a quote may be invented, so what it says about itself makes nothing stricter
const isQuoted = ({ sourceQuotes }: Requirement) => sourceQuotes.length > 0;

const isHard = (item: Requirement) => isQuoted(item) && item.hard;

// On the resume, a hard permit, degree or certificate decides eligibility. What an application form asks
// decides it whatever its kind is, and what every applicant claims never does.
const DECIDES = {
  resume: (item: Requirement) =>
    isHard(item) && ['eligibility', 'certification', 'degree'].includes(item.kind),
  form: isHard,
  assumed: () => false,
};

// The items of a group that its eligibility hangs on: none where the group decides nothing, those that decide
// where all are asked for, and every side of a choice, since any of them can meet it. The checklist of the
// application page words the same rule, so change both.
export function eligibilityItems(group: RequirementGroup): Requirement[] {
  const { mode, items } = group;
  const decides = DECIDES[placeOf(group)];
  if (!items.some(decides)) {
    return [];
  }
  return mode === 'all_of' ? items.filter(decides) : items;
}

// Whether a group that has nothing for the fit is there for eligibility. One of the form that decides
// nothing, such as some travel, is not, and neither is what every applicant claims.
const isOfEligibility = (group: RequirementGroup) =>
  placeOf(group) === 'resume' || eligibilityItems(group).length > 0;

function eligibilityOf(
  groups: readonly RequirementGroup[],
  statusOf: (item: Requirement) => ItemStatus,
): Eligibility {
  const statuses = groups.flatMap((group) => {
    const items = eligibilityItems(group);
    return items.length > 0 ? [groupStatus(group.mode, items.map(statusOf))] : [];
  });
  if (statuses.includes('not_met_confirmed')) {
    return 'ineligible';
  }
  return statuses.every((status) => status === 'met') ? 'eligible' : 'unconfirmed';
}

const round = (value: number) => Math.round(value * 10) / 10;

// The three outputs of the design, section 6. An item without a status counts as unknown.
export function scoreApplication(
  analysis: Pick<PostingAnalysis, 'groups'>,
  assessment: readonly { itemId: string; status: ItemStatus }[],
  weights: ScoringWeights,
): Score {
  const given = new Map(assessment.map(({ itemId, status }) => [itemId, status]));
  const statusOf = ({ id }: Requirement) => given.get(id) ?? 'unknown';
  const eligibility = eligibilityOf(analysis.groups, statusOf);
  const statusOfGroup = ({ mode, items }: RequirementGroup) =>
    groupStatus(mode, items.map(statusOf));
  // only what a resume can show counts toward the fit
  const onResume = analysis.groups.filter((group) => placeOf(group) === 'resume');
  const unknownCount = onResume.filter((group) => statusOfGroup(group) === 'unknown').length;

  // Work authorization and the like is no qualification. In a choice it stays, as another way to meet it.
  const qualifying = onResume.flatMap((group) => {
    const items = group.items.filter((item) => item.kind !== 'eligibility' && isQuoted(item));
    return items.length === 0 ? [] : [group.mode === 'any_of' ? group : { ...group, items }];
  });
  const points = { met: 1, partial: weights.partial, not_met_confirmed: 0 };
  let all = 0;
  let known = 0;
  let reached = 0;
  for (const group of qualifying) {
    const status = statusOfGroup(group);
    const weight = group.items.some((item) => isQuoted(item) && item.importance === 'required')
      ? weights.required
      : weights.preferred;
    all += weight;
    if (status !== 'unknown') {
      known += weight;
      reached += weight * points[status];
    }
  }
  if (known === 0) {
    return {
      eligibility,
      fit: null,
      completeness: 0,
      lowConfidence: true,
      rankingScore: 0,
      state:
        analysis.groups.length === 0
          ? 'no_requirements'
          : all === 0 && analysis.groups.every(isOfEligibility)
            ? 'eligibility_only'
            : 'not_assessed',
      unknownCount,
    };
  }
  const completeness = known / all;
  const fit = (reached / known) * 100;
  return {
    eligibility,
    fit: round(fit),
    completeness: round(completeness * 100),
    lowConfidence: completeness * 100 < weights.threshold,
    rankingScore: round(fit * completeness),
    state: 'assessed',
    unknownCount,
  };
}

const ELIGIBILITY_ORDER: Eligibility[] = ['eligible', 'unconfirmed', 'ineligible'];

// Sorts the best application first; one without a score comes last
export function compareScores(a: Score | null, b: Score | null): number {
  if (a === null || b === null) {
    return Number(a === null) - Number(b === null);
  }
  return (
    ELIGIBILITY_ORDER.indexOf(a.eligibility) - ELIGIBILITY_ORDER.indexOf(b.eligibility) ||
    Number(a.lowConfidence) - Number(b.lowConfidence) ||
    b.rankingScore - a.rankingScore ||
    (b.fit ?? -1) - (a.fit ?? -1)
  );
}
