// Invented drafts and facts for the specs of this folder
import type {
  ClaimResponse,
  DraftResponse,
  FactPayload,
  FactResponse,
  FactsResponse,
  ResumeEntry,
  TruthProblem,
  Unit,
  UnitTruth,
} from '@resumetailor/shared';

export const MARKUP = '<img src=x onerror=alert(1)>';

const accomplishment = (
  text: string,
  change: Partial<Extract<FactPayload, { kind: 'accomplishment' }>> = {},
): FactPayload => ({
  kind: 'accomplishment',
  schemaVersion: 1,
  text,
  use: 'free',
  action: null,
  object: null,
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
  ...change,
});

export const fact = (
  id: string,
  payload: FactPayload,
  containerId: string | null = 'job',
): FactResponse => {
  const revision = {
    id: `${id}-r`,
    number: 1,
    payload,
    source: { kind: 'manual' as const },
    status: 'approved' as const,
    note: null,
    createdAt: '2026-01-02T00:00:00Z',
  };
  return {
    id,
    kind: payload.kind,
    containerId,
    status: 'active',
    current: revision,
    newest: revision,
    before: null,
  };
};

export const facts = (more: FactResponse[] = []): FactsResponse => ({
  containers: [{ id: 'job', kind: 'job', name: 'Example Works' }],
  facts: [
    fact(
      'billing',
      accomplishment('Built the billing store in Go', {
        metrics: [
          {
            id: 'm1',
            type: 'count',
            period: null,
            lead: 'serving',
            value: 40,
            atLeast: false,
            unit: null,
            what: 'teams',
          },
        ],
      }),
    ),
    fact('routes', accomplishment('Planned the delivery routes', { use: 'quote_only' })),
    fact('alerts', accomplishment('Set up the alerts')),
    fact('other', accomplishment('Taught a cooking class'), 'school'),
    ...more,
  ],
});

export const unit = (id: string, text: string, cites: string[], revision = 1): Unit => ({
  id,
  revision,
  kind: 'bullet',
  text,
  supportingFactRevisionIds: cites,
});

// a skill of the Skills section, which cites the record's claim of it
export const skill = (id: string, name: string): Unit => ({
  ...unit(id, name, [`${id}-claim-r`]),
  kind: 'skill_item',
});

export const skillClaim = (id: string, name: string): FactResponse =>
  fact(`${id}-claim`, { kind: 'skill_claim', schemaVersion: 1, skill: name, detail: null }, null);

export const truth = (change: Partial<UnitTruth> = {}): UnitTruth => ({
  claims: [],
  problems: [],
  approvedAt: null,
  sameModelAsWriter: false,
  ...change,
});

export const unchecked = (): UnitTruth =>
  truth({
    claims: null,
    problems: [
      { code: 'not_checked', quote: null, message: 'The second model has not checked this.' },
    ],
  });

export const flagged = (text: string): UnitTruth => {
  const claim: ClaimResponse = {
    text,
    status: 'unsupported',
    factRevisionIds: [],
    unknownFact: false,
    explanation: `No fact says ${MARKUP}`,
    flagged: true,
    clearedBy: null,
  };
  const problem: TruthProblem = {
    code: 'claim_flagged',
    quote: text,
    message: `The checker finds “${text}” unsupported.`,
  };
  return truth({ claims: [claim], problems: [problem] });
};

export const entry = (id: string, title: string, units: Unit[]): ResumeEntry => ({
  id,
  containerId: 'job',
  title,
  org: 'Example Works',
  dates: { start: '2024-03', end: 'present' },
  units,
});

export const units = (): Unit[] => [
  unit('u1', 'Built the billing store in Go', ['billing-r']),
  unit('u2', 'Planned the delivery routes', ['routes-r']),
  unit('u3', `Set up ${MARKUP} alerts`, ['alerts-old']),
];

export function draft(change: Partial<DraftResponse> = {}, lines: Unit[] = units()): DraftResponse {
  return {
    id: 'd1',
    applicationId: 'a1',
    revision: 5,
    document: {
      schemaVersion: 1,
      header: { name: 'Robin Sample', emails: [], phones: [], addressLines: [], urls: [] },
      pageTarget: 1,
      sections: [
        { id: 'work', heading: 'Work experience', entries: [entry('e1', 'Engineer', lines)] },
        { id: 'projects', heading: 'Projects', entries: [] },
        { id: 'education', heading: 'Education', entries: [entry('e2', 'Student', [])] },
        {
          id: 'skills',
          heading: 'Skills',
          entries: [
            { id: 'e3', containerId: null, title: null, org: null, dates: null, units: [] },
          ],
        },
      ],
    },
    checks: Object.fromEntries(lines.map(({ id }) => [id, []])),
    truth: Object.fromEntries(
      lines.map(({ id }) => [id, truth(id === 'u1' ? { approvedAt: '2026-01-03T00:00:00Z' } : {})]),
    ),
    headingChecks: {},
    suggestions: [],
    ...change,
  };
}
