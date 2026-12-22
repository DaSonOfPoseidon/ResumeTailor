import { randomUUID } from 'node:crypto';
import type { PostingAnalysis, Requirement, RequirementGroup } from '@resumetailor/shared';
import { checkQuotes, dedupeRequirements } from './requirements.js';

const item = (term: string, part: Partial<Requirement> = {}): Requirement => ({
  id: randomUUID(),
  kind: 'skill',
  term,
  importance: 'required',
  hard: false,
  minYears: null,
  sourceQuotes: [term],
  ...part,
});
const group = (mode: RequirementGroup['mode'], ...items: Requirement[]): RequirementGroup => ({
  id: randomUUID(),
  mode,
  items,
});
const analysis = (...groups: RequirementGroup[]): PostingAnalysis => ({
  title: null,
  company: null,
  groups,
  dropped: [],
});
const shape = ({ groups }: PostingAnalysis) =>
  groups.map(({ items }) => items.map(({ term, importance }) => `${term}:${importance}`));
const skills = [{ canonical: 'JavaScript', synonyms: ['JS'] }];

describe('checkQuotes', () => {
  it('drops an invented quote with its requirement, and says so', () => {
    const checked = checkQuotes(
      analysis(
        group('all_of', item('Go', { sourceQuotes: ['You  know “Go”', 'loves Go'] })),
        group('any_of', item('Rust', { sourceQuotes: ['Rust is a must'] }), item('SQL')),
        group('all_of', item('Perl')),
      ),
      'you know "Go" and SQL\nwell',
    );
    expect(
      checked.groups.map(({ items }) => items.map(({ sourceQuotes }) => sourceQuotes)),
    ).toEqual([[['You  know “Go”']], [[], ['SQL']]]);
    expect(checked.dropped).toEqual([
      { term: 'Rust', quotes: ['Rust is a must'] },
      { term: 'Perl', quotes: ['Perl'] },
    ]);
  });

  it('keeps a choice a choice when the posting has no quote for one side', () => {
    const choice = group('any_of', item('Java'), item('C#', { sourceQuotes: ['C# experience'] }));
    const checked = dedupeRequirements(checkQuotes(analysis(choice), 'Java or C#'), skills);
    expect(shape(checked)).toEqual([['Java:required', 'C#:required']]);
    expect(checked.groups[0]!.items.map(({ sourceQuotes }) => sourceQuotes)).toEqual([
      ['Java'],
      [],
    ]);
    expect(checked.dropped).toEqual([{ term: 'C#', quotes: ['C# experience'] }]);
  });

  it('drops a choice when the posting has a quote for no side', () => {
    const checked = checkQuotes(
      analysis(group('any_of', item('Java'), item('C#'))),
      'We use Python',
    );
    expect(checked.groups).toEqual([]);
    expect(checked.dropped.map(({ term }) => term)).toEqual(['Java', 'C#']);
  });

  it.each([
    ['Go', 'We use Google', 0],
    ['Go', 'We use Google and Go.', 1],
    ['C++', 'C++, C#', 1],
    ['C', 'C++ required', 0],
    ['C', 'C# required', 0],
    ['F', 'F# and SQL', 0],
    ['C', 'C++, C# and C.', 1],
    ['C#', 'We use C#.', 1],
    ['Java 17', 'Java 17+ required', 1],
    ['C', 'C++11 required', 0],
    ['Java', 'Java+Spring', 1],
    ['BS', 'BS+ preferred', 1],
    ['Go', 'Go#Rust', 1],
    ['a team', 'be a\nteam lead', 1],
    ['Java', 'We use JavaScript', 0],
    // no spaces between the words, or particles written onto them
    ['熟悉数据库', '要求熟悉数据库设计。', 1],
    ['開発経験', 'サーバーの開発経験が必要です', 1],
    ['พัฒนา', 'งานพัฒนาระบบ', 1],
    ['자바 개발 경험', '자바 개발 경험이 있는 분', 1],
    ['Java', 'Javaの経験', 1],
    ['云计算经验', '要求熟悉数据库设计。', 0],
  ])('looks for whole words: "%s" in "%s"', (quote, text, found) => {
    expect(checkQuotes(analysis(group('all_of', item(quote))), text).groups).toHaveLength(found);
  });
});

describe('dedupeRequirements', () => {
  it('merges a preferred and a required one into required, with both quotes', () => {
    const merged = dedupeRequirements(
      analysis(
        group('all_of', item('JS', { importance: 'preferred', sourceQuotes: ['JS a plus'] })),
        group(
          'all_of',
          item('JavaScript', { sourceQuotes: ['must know JavaScript'] }),
          item('SQL'),
        ),
      ),
      skills,
    );
    expect(shape(merged)).toEqual([['JavaScript:required', 'SQL:required']]);
    expect(merged.groups[0]!.items[0]!.sourceQuotes.sort()).toEqual([
      'JS a plus',
      'must know JavaScript',
    ]);
  });

  it('keeps a choice whole, and merges the same choice', () => {
    const merged = dedupeRequirements(
      analysis(
        group('all_of', item('Java')),
        group('any_of', item('Java', { importance: 'preferred' }), item('C#')),
        group('any_of', item('c#', { hard: true }), item('java', { importance: 'preferred' })),
      ),
      skills,
    );
    expect(shape(merged)).toEqual([['Java:required'], ['Java:preferred', 'C#:required']]);
    expect(merged.groups[1]!.items[1]!.hard).toBe(true);
  });

  it('takes no importance or hardness from a side without a quote', () => {
    const unquoted = item('Java', { hard: true, sourceQuotes: [] });
    for (const items of [
      [item('Java', { importance: 'preferred' }), unquoted],
      [unquoted, item('Java', { importance: 'preferred' })],
    ]) {
      const merged = dedupeRequirements(analysis(group('any_of', ...items, item('C#'))), skills)
        .groups[0]!.items[0]!;
      expect(merged).toMatchObject({
        importance: 'preferred',
        hard: false,
        sourceQuotes: ['Java'],
      });
    }
  });

  it('keeps other kinds and other years apart', () => {
    const years = (minYears: number, importance: 'required' | 'preferred') =>
      group('all_of', item('Go', { kind: 'years', minYears, importance }));
    const merged = dedupeRequirements(
      analysis(group('all_of', item('Go')), years(3, 'required'), years(5, 'preferred')),
      skills,
    );
    expect(merged.groups).toHaveLength(3);
  });
});
