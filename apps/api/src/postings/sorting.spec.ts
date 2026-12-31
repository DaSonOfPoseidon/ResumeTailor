import { randomUUID } from 'node:crypto';
import type {
  PostingAnalysis,
  Requirement,
  RequirementGroup,
  RequirementPlace,
} from '@resumetailor/shared';
import { placesOfReply, batchesOf, placesFrom, sortByCode, withPlaces } from './sorting.js';

const SKILLS = [
  { canonical: 'Go', synonyms: ['Golang'] },
  { canonical: 'Kubernetes', synonyms: ['K8s'] },
];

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
const group = (...items: Requirement[]): RequirementGroup => ({
  id: randomUUID(),
  mode: items.length > 1 ? 'any_of' : 'all_of',
  items,
});
const byCode = (...groups: RequirementGroup[]) => sortByCode(groups, SKILLS);

describe('what code decides by itself', () => {
  it.each([
    ['a degree', item('Computer Science', { kind: 'degree' })],
    ['a certification', item('Security+', { kind: 'certification' })],
    ['years of experience', item('customer support', { kind: 'years', minYears: 5 })],
    ['a number of years, whatever the kind', item('Customer communication', { minYears: 3 })],
    ['a term that names a diploma', item('High school diploma or equivalent')],
    ['a term that names a GED', item('GED')],
    ['a term that names a degree', item("Bachelor's degree in Computer Science")],
    ['a term that names a certification', item('CompTIA Security+ certification')],
    ['a term that names a certificate', item('Teaching certificate')],
    ['someone who is certified', item('Certified welder')],
    ['a commercial license', item("Commercial Driver's License (CDL) Class A")],
    ['a CDL', item('CDL Class B')],
    ['a professional license', item('Professional Engineer licence')],
    ['a professional licensure', item('Professional licensure in the state')],
    ['a skill of the dictionary', item('Kubernetes')],
    ['another name of one', item('golang.')],
  ])('puts %s on the resume', (_, requirement) => {
    const found = group(requirement);
    expect(byCode(found)).toEqual({
      decided: [{ groupId: found.id, place: 'resume', by: 'code' }],
      open: [],
    });
  });

  it.each([
    "Valid driver's license",
    'Experience in driver licensing systems',
    'Familiarity with commercial software',
    'Ability to work with a high degree of accuracy',
    'Birth certificate',
    'Willingness to travel up to 25%',
    'Go-getter attitude',
  ])('leaves “%s” to the model', (term) => {
    const found = group(item(term));
    expect(byCode(found)).toEqual({ decided: [], open: [found] });
  });

  it('leaves a sorted group alone', () => {
    const sorted = {
      ...group(item('Ability to lift 50 pounds')),
      sorted: { place: 'resume', by: 'user' } as const,
    };
    const degree = {
      ...group(item('A degree', { kind: 'degree' })),
      sorted: { place: 'assumed', by: 'user' } as const,
    };
    expect(byCode(sorted, degree)).toEqual({ decided: [], open: [] });
  });

  it('puts a choice on the resume when one side belongs there', () => {
    const choice = group(item('Ability to learn'), item('Kubernetes'));
    expect(byCode(choice).decided).toEqual([{ groupId: choice.id, place: 'resume', by: 'code' }]);
    const open = group(item('Java'), item('C#'));
    expect(byCode(open).open).toEqual([open]);
  });

  it.each([0, 1, 20, 21])('asks about %i requirements in batches of 20', (count) => {
    const groups = Array.from({ length: count }, (_, at) => group(item(`Thing ${at}`)));
    const batches = batchesOf(groups);
    expect(batches.map((batch) => batch.length)).toEqual(
      count === 0 ? [] : count <= 20 ? [count] : [20, 1],
    );
    expect(batches.flat().map(({ term }) => term)).toEqual(groups.map((g) => g.items[0]!.term));
  });
});

describe('what the model said', () => {
  const choice = () => group(item('one'), item('two'));
  const placeOfChoice = (...places: (RequirementPlace | undefined)[]) => {
    const found = group(...places.map((_, at) => item(`${at}`)));
    const answers = places.flatMap((place, at): [string, RequirementPlace][] =>
      place ? [[found.items[at]!.id, place]] : [],
    );
    return placesFrom([found], new Map(answers)).map(({ place }) => place);
  };

  it.each([
    [['resume', 'form'], 'resume'],
    [['assumed', 'resume'], 'resume'],
    [['assumed', 'form'], 'form'],
    [['assumed', 'assumed'], 'assumed'],
    [['form', 'form'], 'form'],
  ] as const)('moves a choice of %j as a whole to %s', (places, expected) => {
    expect(placeOfChoice(...places)).toEqual([expected]);
  });

  it('leaves a group unsorted when a side got no answer', () => {
    expect(placeOfChoice('form', undefined)).toEqual([]);
  });

  it.each([
    [['assumed'], [true], { place: 'resume', by: 'code' }],
    [['assumed', 'assumed'], [false, true], { place: 'resume', by: 'code' }],
    [['form'], [true], { place: 'form', by: 'model' }],
    [['assumed', 'form'], [true, false], { place: 'form', by: 'model' }],
  ] as const)('never assumes a hard requirement: %j, hard %j', (places, hard, expected) => {
    const found = group(...places.map((_, at) => item(`${at}`, { hard: hard[at]! })));
    const answers = new Map(places.map((place, at) => [found.items[at]!.id, place]));
    expect(placesFrom([found], answers)).toEqual([{ groupId: found.id, ...expected }]);
  });

  it('takes the answers by their ref, and no other', () => {
    const groups = [choice(), group(item('three')), group(item('four')), group(item('five'))];
    const batch = batchesOf(groups)[0]!;
    const answers = placesOfReply(batch, [
      { ref: 1, group: 'form' },
      { ref: 2, group: 'assumed' },
      // twice, and not the same: no answer
      { ref: 3, group: 'form' },
      { ref: 3, group: 'assumed' },
      // twice and the same is one answer
      { ref: 4, group: 'assumed' },
      { ref: 4, group: 'assumed' },
      // no such refs; 5 gets none
      { ref: 0, group: 'form' },
      { ref: 6, group: 'form' },
      { ref: 1.5, group: 'form' },
    ]);
    expect(placesFrom(groups, answers)).toEqual([
      { groupId: groups[0]!.id, place: 'form', by: 'model' },
      { groupId: groups[2]!.id, place: 'assumed', by: 'model' },
    ]);
  });
});

describe('writing the places into the analysis', () => {
  it('fills only the groups that are still unsorted, matched by id', () => {
    const moved = { ...group(item('a')), sorted: { place: 'resume', by: 'user' } as const };
    const open = group(item('b'));
    const left = group(item('c'));
    const analysis: PostingAnalysis = {
      title: null,
      company: null,
      groups: [moved, open, left],
      dropped: [],
    };
    const written = withPlaces(analysis, [
      { groupId: moved.id, place: 'assumed', by: 'model' },
      { groupId: open.id, place: 'form', by: 'model' },
      { groupId: randomUUID(), place: 'form', by: 'model' },
    ]);
    expect(written).toEqual({
      ...analysis,
      groups: [moved, { ...open, sorted: { place: 'form', by: 'model' } }, left],
    });
  });
});
