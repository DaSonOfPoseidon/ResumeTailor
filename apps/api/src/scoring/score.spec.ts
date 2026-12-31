import { randomUUID } from 'node:crypto';
import type {
  ItemStatus,
  Requirement,
  RequirementGroup,
  RequirementPlace,
  Score,
} from '@resumetailor/shared';
import { compareScores, eligibilityItems, groupStatus, scoreApplication } from './score.js';

const WEIGHTS = {
  required: 3,
  preferred: 1,
  partial: 0.5,
  threshold: 50,
  formula: 'fit*completeness',
} as const;

const M = 'met';
const P = 'partial';
const U = 'unknown';
const N = 'not_met_confirmed';

describe('groupStatus', () => {
  it.each([
    ['any_of', [M, N, U], M],
    ['any_of', [P, U, N], P],
    ['any_of', [N, N], N],
    ['any_of', [N, U], U],
    ['any_of', [U, U], U],
    ['all_of', [M, M], M],
    ['all_of', [M, U, N], N],
    ['all_of', [M, P, U], U],
    ['all_of', [M, P], P],
    ['all_of', [P, P], P],
  ] as const)('%s of %j is %s', (mode, statuses, expected) => {
    expect(groupStatus(mode, statuses)).toBe(expected);
  });
});

describe('the items that eligibility hangs on', () => {
  const item = (term: string, part: Partial<Requirement> = {}): Requirement => ({
    id: randomUUID(),
    kind: 'other',
    term,
    importance: 'required',
    hard: false,
    minYears: null,
    sourceQuotes: [term],
    ...part,
  });
  const terms = (
    place: RequirementPlace | undefined,
    mode: RequirementGroup['mode'],
    ...items: Requirement[]
  ) =>
    eligibilityItems({
      id: randomUUID(),
      mode,
      items,
      ...(place && { sorted: { place, by: 'model' as const } }),
    }).map(({ term }) => term);
  const hard = item('hard', { hard: true });
  const soft = item('soft');
  const invented = item('invented', { hard: true, sourceQuotes: [] });

  it('are every side of a choice with a hard one, and the hard ones where all are asked for', () => {
    expect(terms('form', 'any_of', soft, hard)).toEqual(['soft', 'hard']);
    expect(terms('form', 'all_of', soft, hard)).toEqual(['hard']);
    // a side without a quote holds the choice open, and makes nothing hard by itself
    expect(terms('form', 'any_of', hard, invented)).toEqual(['hard', 'invented']);
    expect(terms('form', 'any_of', soft, invented)).toEqual([]);
    expect(terms('form', 'all_of', hard, invented)).toEqual(['hard']);
    expect(terms('form', 'any_of', soft, item('other'))).toEqual([]);
  });

  it('are, on the resume, of a permit, a degree or a certificate only, and none that is assumed', () => {
    const permit = item('permit', { kind: 'eligibility', hard: true });
    expect(terms(undefined, 'any_of', soft, permit)).toEqual(['soft', 'permit']);
    expect(terms('resume', 'all_of', hard, permit)).toEqual(['permit']);
    expect(terms('resume', 'any_of', hard, soft)).toEqual([]);
    expect(terms('assumed', 'any_of', permit, hard)).toEqual([]);
  });
});

// one group per entry: its status and what is special about its only item
function score(...entries: [ItemStatus, Partial<Requirement>?][]): Score {
  const assessment: { itemId: string; status: ItemStatus }[] = [];
  const groups = entries.map(([status, part = {}]): RequirementGroup => {
    const id = randomUUID();
    assessment.push({ itemId: id, status });
    return {
      id: randomUUID(),
      mode: 'all_of',
      items: [
        {
          id,
          kind: 'skill',
          term: 'x',
          importance: 'required',
          hard: false,
          minYears: null,
          sourceQuotes: ['x'],
          ...part,
        },
      ],
    };
  });
  return scoreApplication({ groups }, assessment, WEIGHTS);
}
const preferred = { importance: 'preferred' } as const;
const permit = { kind: 'eligibility', hard: true } as const;

describe('scoreApplication', () => {
  it('weighs required over preferred, over what is known', () => {
    // 3 + 0.5 of 3 + 0 of 1, out of 7 known; 3 unknown
    expect(score([M], [P], [N, preferred], [U])).toEqual({
      eligibility: 'eligible',
      fit: 64.3,
      completeness: 70,
      lowConfidence: false,
      rankingScore: 45,
      state: 'assessed',
      unknownCount: 1,
    });
  });

  it('has no fit when nothing is known, and says when nothing is asked', () => {
    expect(score([U], [U, preferred])).toMatchObject({
      fit: null,
      completeness: 0,
      state: 'not_assessed',
    });
    expect(score([M, permit])).toMatchObject({
      fit: null,
      state: 'eligibility_only',
      eligibility: 'eligible',
    });
    expect(score()).toMatchObject({ fit: null, state: 'no_requirements', eligibility: 'eligible' });
  });

  it('decides eligibility only from hard permits, degrees and certificates, and keeps permits out of the fit', () => {
    expect(score([M], [U, permit])).toMatchObject({
      eligibility: 'unconfirmed',
      fit: 100,
      completeness: 100,
    });
    expect(score([M], [N, permit])).toMatchObject({ eligibility: 'ineligible', fit: 100 });
    expect(score([M, permit], [M, { kind: 'degree', hard: true }]).eligibility).toBe('eligible');
    expect(score([N, { hard: true }], [N, { kind: 'degree' }]).eligibility).toBe('eligible');
  });

  it('takes only the hard items of a group for eligibility', () => {
    const [permitId, skillId] = [randomUUID(), randomUUID()];
    const base = {
      term: 'x',
      importance: 'required' as const,
      minYears: null,
      sourceQuotes: ['x'],
    };
    const items: Requirement[] = [
      { ...base, id: permitId, kind: 'eligibility', hard: true },
      { ...base, id: skillId, kind: 'skill', hard: false },
    ];
    const scored = (
      mode: RequirementGroup['mode'],
      permitStatus: ItemStatus,
      skill: ItemStatus = N,
    ) =>
      scoreApplication(
        { groups: [{ id: randomUUID(), mode, items }] },
        [
          { itemId: permitId, status: permitStatus },
          { itemId: skillId, status: skill },
        ],
        WEIGHTS,
      );
    const eligibility = (mode: RequirementGroup['mode'], status: ItemStatus) =>
      scored(mode, status).eligibility;
    // and the permit is no part of the fit
    expect(scored('all_of', N, M)).toMatchObject({ fit: 100, completeness: 100 });
    expect(scored('all_of', U, M)).toMatchObject({ fit: 100, completeness: 100 });
    expect(eligibility('all_of', M)).toBe('eligible');
    expect(eligibility('all_of', N)).toBe('ineligible');
    expect(eligibility('any_of', U)).toBe('unconfirmed');
  });

  it.each([
    ['certification', 'certification'],
    ['eligibility', 'skill'],
  ] as const)(
    'makes nothing stricter for a side without a quote: a %s beside a %s',
    (kind, inventedKind) => {
      const [quoted, invented, other] = [randomUUID(), randomUUID(), randomUUID()];
      const base = { term: 'x', minYears: null };
      const side: Requirement = {
        ...base,
        id: quoted,
        kind,
        importance: 'preferred',
        hard: false,
        sourceQuotes: ['x'],
      };
      const scored = scoreApplication(
        {
          groups: [
            {
              id: randomUUID(),
              mode: 'any_of',
              items: [
                side,
                {
                  ...base,
                  id: invented,
                  kind: inventedKind,
                  importance: 'required',
                  hard: true,
                  sourceQuotes: [],
                },
              ],
            },
            {
              id: randomUUID(),
              mode: 'all_of',
              items: [{ ...side, id: other, kind: 'skill', importance: 'required', hard: false }],
            },
          ],
        },
        [{ itemId: other, status: M }],
        WEIGHTS,
      );
      // a preferred certification weighs 1 beside the 3 of the skill, and a permit is no part of the fit
      expect(scored).toMatchObject({
        eligibility: 'eligible',
        completeness: kind === 'certification' ? 75 : 100,
      });
    },
  );

  // one group per entry, as `score`, each with the place that it was sorted to
  function placed(...entries: [RequirementPlace, ItemStatus, Partial<Requirement>?][]): Score {
    const assessment: { itemId: string; status: ItemStatus }[] = [];
    const groups = entries.map(([place, status, part = {}]): RequirementGroup => {
      const id = randomUUID();
      assessment.push({ itemId: id, status });
      return {
        id: randomUUID(),
        mode: 'all_of',
        sorted: { place, by: 'model' },
        items: [
          {
            id,
            kind: 'skill',
            term: 'x',
            importance: 'required',
            hard: false,
            minYears: null,
            sourceQuotes: ['x'],
            ...part,
          },
        ],
      };
    });
    return scoreApplication({ groups }, assessment, WEIGHTS);
  }

  it('counts only what is on the resume toward fit, completeness and unknowns', () => {
    const alone = placed(['resume', M], ['resume', U]);
    expect(alone).toMatchObject({ fit: 100, completeness: 50, unknownCount: 1 });
    expect(
      placed(
        ['resume', M],
        ['resume', U],
        ['form', U],
        ['form', N],
        ['assumed', U],
        ['assumed', M],
      ),
    ).toEqual({ ...alone, eligibility: 'eligible' });
  });

  it('takes eligibility from every hard requirement of the form, and none that is assumed', () => {
    const hard = { kind: 'other', hard: true } as const;
    expect(placed(['resume', M], ['form', N, hard]).eligibility).toBe('ineligible');
    expect(placed(['resume', M], ['form', U, hard]).eligibility).toBe('unconfirmed');
    expect(placed(['resume', M], ['form', M, hard]).eligibility).toBe('eligible');
    // a soft one decides nothing, nor does one without a quote
    expect(placed(['form', N, { kind: 'eligibility' }]).eligibility).toBe('eligible');
    expect(placed(['form', N, { ...hard, sourceQuotes: [] }]).eligibility).toBe('eligible');
    // on the resume it is as before: a hard permit, degree or certificate only
    expect(placed(['resume', N, hard]).eligibility).toBe('eligible');
    expect(placed(['assumed', N, permit]).eligibility).toBe('eligible');
    expect(placed(['assumed', N, hard]).eligibility).toBe('eligible');
  });

  it('takes only the hard sides of a form group where all are asked for', () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const base = {
      term: 'x',
      kind: 'other',
      importance: 'required',
      minYears: null,
      sourceQuotes: ['x'],
    } as const;
    const eligibility = (mode: RequirementGroup['mode']) =>
      scoreApplication(
        {
          groups: [
            {
              id: randomUUID(),
              mode,
              sorted: { place: 'form', by: 'user' },
              items: [
                { ...base, id: a, hard: true, sourceQuotes: ['x'] },
                { ...base, id: b, hard: false, sourceQuotes: ['x'] },
              ],
            },
          ],
        },
        [
          { itemId: a, status: M },
          { itemId: b, status: N },
        ],
        WEIGHTS,
      ).eligibility;
    expect(eligibility('all_of')).toBe('eligible');
    expect(eligibility('any_of')).toBe('eligible');
  });

  it('says what is true where nothing is on the resume', () => {
    const condition = { kind: 'other', hard: true } as const;
    expect(placed(['form', U, condition])).toMatchObject({
      fit: null,
      completeness: 0,
      state: 'eligibility_only',
      unknownCount: 0,
    });
    // a resume group of permits beside it is eligibility too
    expect(placed(['form', U, condition], ['resume', U, permit]).state).toBe('eligibility_only');
    // requirements were found, and not all of them are a question of eligibility
    expect(placed(['assumed', U]).state).toBe('not_assessed');
    expect(placed(['form', U]).state).toBe('not_assessed');
    expect(placed(['form', U, condition], ['form', U]).state).toBe('not_assessed');
    expect(placed(['form', U, condition], ['assumed', U]).state).toBe('not_assessed');
    expect(placed(['resume', U, permit], ['assumed', U])).toMatchObject({
      fit: null,
      state: 'not_assessed',
    });
  });

  it('scores groups that are not sorted as groups of the resume', () => {
    const entries: [ItemStatus, Partial<Requirement>?][] = [
      [M],
      [P],
      [N, preferred],
      [U],
      [N, permit],
    ];
    const sorted = entries.map(
      ([status, part]): [RequirementPlace, ItemStatus, Partial<Requirement>?] => [
        'resume',
        status,
        part,
      ],
    );
    expect(score(...entries)).toEqual(placed(...sorted));
  });

  it('ranks a well-known fit over a perfect one that is mostly unknown', () => {
    const perfect = score([M, preferred], [U], [U, preferred]);
    const good = score([M], [M], [N, preferred]);
    expect([perfect.fit, perfect.completeness]).toEqual([100, 20]);
    expect(good.fit).toBe(85.7);
    expect([perfect, good].sort(compareScores)).toEqual([good, perfect]);
  });

  it('sorts by eligibility, then low confidence, then rank, and what has no score last', () => {
    const base = score([M]);
    const weak = { ...base, fit: 20, rankingScore: 20 };
    const unsure = { ...base, lowConfidence: true, rankingScore: 49 };
    const unconfirmed = { ...base, eligibility: 'unconfirmed' as const };
    const list = [null, unconfirmed, unsure, weak, base];
    expect(list.sort(compareScores)).toEqual([base, weak, unsure, unconfirmed, null]);
  });
});
