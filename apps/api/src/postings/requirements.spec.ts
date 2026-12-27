import { randomUUID } from 'node:crypto';
import type { PostingAnalysis, Requirement, RequirementGroup } from '@resumetailor/shared';
import { checkQuotes, dedupeRequirements, readAnalysis } from './requirements.js';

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

  const cut = (quote: string, part: Partial<Requirement> = {}) =>
    group('all_of', item('Operating the…', { sourceQuotes: [quote], ...part }));

  it('merges a cut term that has the same quote', () => {
    const merged = dedupeRequirements(
      analysis(
        cut('Operating the  services', { importance: 'preferred' }),
        cut('operating the services'),
      ),
      skills,
    );
    expect(shape(merged)).toEqual([['Operating the…:required']]);
  });

  it('merges no cut term with another quote, or without one', () => {
    const merged = dedupeRequirements(
      analysis(
        cut('Operating the services'),
        cut('Operating the servers'),
        group('any_of', item('Operating the…', { sourceQuotes: [] }), item('C#')),
        group('any_of', item('Operating the…', { sourceQuotes: [] }), item('C#')),
      ),
      skills,
    );
    expect(merged.groups).toHaveLength(4);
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

describe('readAnalysis', () => {
  const found = (term: string, quote = term) => ({
    kind: 'skill' as const,
    term,
    hard: false,
    minYears: 0,
    sourceQuotes: [quote],
  });
  type Found = ReturnType<typeof found>;
  const read = (required: Found[], preferred: Found[], text: string) =>
    readAnalysis(
      { title: '', company: 'Example Works', duties: ['run servers'], required, preferred },
      text,
      skills,
    );
  const modes = ({ groups }: PostingAnalysis) =>
    groups.map(({ mode, items }) => [mode, ...items.map(({ term }) => term)]);

  it.each([
    ['Java or C#', ['Java', 'C#']],
    ['experience with Java, C# or Go', ['Java', 'C#', 'Go']],
    ['Java, C#, or Go', ['Java', 'C#', 'Go']],
    ['3 years of experience in Java OR Kotlin', ['Java', 'Kotlin']],
    ['TypeScript,  Python or\nC#', ['TypeScript', 'Python', 'C#']],
    ['C# or C', ['C', 'C#']],
    ['Java and/or C#', ['Java', 'C#']],
    ['Java or Kotlin, or Scala', ['Java', 'Kotlin', 'Scala']],
    ['Embedded devices or networking', ['Embedded devices', 'networking']],
  ])('makes one choice of the terms that "%s" offers', (quote, terms) => {
    const analysis = read(
      terms.map((term) => found(term, quote)),
      [],
      quote,
    );
    expect(modes(analysis)).toEqual([['any_of', ...terms]]);
  });

  it.each([
    ['Linux and Git', ['Linux', 'Git']],
    ['C++, Python, and C#', ['C++', 'Python', 'C#']],
    ['Java, C#', ['Java', 'C#']],
    ['Docker and monitoring tools such as Grafana', ['Docker', 'Grafana']],
    // only commas, spaces, "or" and "and/or" may stand between the terms
    ['Java or C# and Go', ['Java', 'C#', 'Go']],
    ['Java or similar, such as C#', ['Java', 'C#']],
    ['Java for C#', ['Java', 'C#']],
    // two choices side by side are not one, which would let one side meet both
    ['Java or Kotlin, Python or Go', ['Java', 'Kotlin', 'Python', 'Go']],
    ['Java, Kotlin or Scala, SQL or Rust', ['Java', 'Kotlin', 'Scala', 'SQL', 'Rust']],
    // the last two are parted by "or", or the comma after it starts something else
    ['Java or Kotlin, SQL', ['Java', 'Kotlin', 'SQL']],
    // a slash is none of them, so this is meant to err on the strict side
    ['Java/Kotlin or Scala', ['Java', 'Kotlin', 'Scala']],
    // a term that the quote doesn't say, and one that has no place of its own
    ['Java or a related language', ['Java', 'Kotlin']],
    ['Developer Tools or Rust', ['Developer', 'Developer Tools', 'Rust']],
    // two words side by side are one phrase, and not two of the things offered
    ['AWS Lambda or Azure', ['AWS', 'Lambda', 'Azure']],
  ])('asks for each term of "%s" by itself', (quote, terms) => {
    const analysis = read(
      terms.map((term) => found(term, quote)),
      [],
      quote,
    );
    expect(modes(analysis)).toEqual(terms.map((term) => ['all_of', term]));
  });

  it('makes no choice across two quotes, nor across the two lists', () => {
    const text = 'Java or Rust. Kafka or SQL.';
    expect(modes(read([found('Java'), found('Rust')], [], text))).toEqual([
      ['all_of', 'Java'],
      ['all_of', 'Rust'],
    ]);
    const lists = read([found('Java', 'Java or Rust')], [found('Rust', 'Java or Rust')], text);
    expect(modes(lists)).toEqual([
      ['all_of', 'Java'],
      ['all_of', 'Rust'],
    ]);
  });

  const quoted = ({ groups }: PostingAnalysis) =>
    groups.map(({ mode, items }) => [mode, ...items.map((i) => `${i.term}: ${i.sourceQuotes}`)]);
  const several = (term: string, ...sourceQuotes: string[]) => ({
    ...found(term, sourceQuotes[0]),
    sourceQuotes,
  });

  it('reads what is also asked for by itself as the choice, with all of its quotes', () => {
    const [alone, choice] = ['You must know Java', 'written in Java or Kotlin'];
    const analysis = read(
      [several('Java', alone, choice, 'Java is a must'), several('Kotlin', choice)],
      [],
      'You must know Java. Our services are written in Java or Kotlin.',
    );

    expect(quoted(analysis)).toEqual([['any_of', `Java: ${alone},${choice}`, `Kotlin: ${choice}`]]);
    expect(analysis.dropped).toEqual([]);
  });

  it('asks by itself for a term that the model returns a second time, apart from the choice', () => {
    const [alone, choice] = ['You must know Java', 'written in Java or Kotlin'];
    const analysis = read(
      [found('Java', alone), found('Java', choice), found('Kotlin', choice)],
      [],
      'You must know Java. Our services are written in Java or Kotlin.',
    );

    expect(quoted(analysis)).toEqual([
      ['all_of', `Java: ${alone}`],
      ['any_of', `Java: ${choice}`, `Kotlin: ${choice}`],
    ]);
  });

  it('keeps both of two choices that share a term', () => {
    const [first, second] = ['Java or Kotlin', 'Java or Scala'];
    const analysis = read(
      [several('Java', first, second), several('Kotlin', first), several('Scala', second)],
      [],
      `${first}. ${second}.`,
    );

    expect(quoted(analysis)).toEqual([
      ['any_of', `Java: ${first},${second}`, `Kotlin: ${first}`],
      ['any_of', `Java: ${first},${second}`, `Scala: ${second}`],
    ]);
  });

  it('makes no choice of a quote that the posting does not have', () => {
    const analysis = read(
      [
        { ...found('Java', 'Must know Java'), sourceQuotes: ['Java or C#', 'Must know Java'] },
        { ...found('C#', 'Must know C#'), sourceQuotes: ['Java or C#', 'Must know C#'] },
      ],
      [],
      'Must know Java. Must know C#.',
    );
    expect(modes(analysis)).toEqual([
      ['all_of', 'Java'],
      ['all_of', 'C#'],
    ]);
  });

  it('takes the importance from the list, checks the quotes and merges', () => {
    const analysis = read(
      [found('JavaScript'), found('Cobol')],
      [found('Kafka', 'Kafka or RabbitMQ'), found('JS'), found('RabbitMQ', 'Kafka or RabbitMQ')],
      'We ask for JavaScript (JS). Kafka or RabbitMQ is a plus.',
    );

    expect(analysis).toMatchObject({ title: null, company: 'Example Works' });
    expect(analysis).not.toHaveProperty('duties');
    expect(shape(analysis)).toEqual([
      ['JavaScript:required'],
      ['Kafka:preferred', 'RabbitMQ:preferred'],
    ]);
    expect(analysis.groups[0]!.items[0]!.sourceQuotes).toEqual(['JavaScript', 'JS']);
    expect(analysis.dropped).toEqual([{ term: 'Cobol', quotes: ['Cobol'] }]);
  });
});
