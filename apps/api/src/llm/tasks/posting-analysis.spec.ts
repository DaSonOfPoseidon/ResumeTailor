import { readAnalysis } from '../../postings/requirements.js';
import { MAX_LIST_ITEMS, postingAnalysisTask } from './posting-analysis.js';

const { system, schema } = postingAnalysisTask;
const [, posting, reply] = /An example\. For the posting "(.+?)", the reply is:\n(.+)$/.exec(
  system,
)!;
const item = { kind: 'skill', term: 'Go', hard: false, minYears: 0, sourceQuotes: ['Go'] };
const answer = (required: number, preferred: number) => ({
  title: '',
  company: '',
  duties: [],
  required: Array(required).fill(item),
  preferred: Array(preferred).fill(item),
});

describe('postingAnalysisTask', () => {
  it('asks for two plain lists, with the duties apart from them', () => {
    expect(system).toContain('Read the posting to its end');
    expect(system).not.toContain('any_of');
    expect(Object.keys(schema.shape)).toEqual([
      'title',
      'company',
      'duties',
      'required',
      'preferred',
    ]);
    expect(postingAnalysisTask).toMatchObject({ promptVersion: 2, schemaVersion: 2 });
  });

  it('shows an example that its own schema takes, and that reads as the posting means it', () => {
    const output = schema.parse(JSON.parse(reply!));
    const { groups } = readAnalysis(output, posting!, []);

    expect(
      groups.map(({ mode, items }) => [
        mode,
        ...items.map(({ term, importance }) => `${term}:${importance}`),
      ]),
    ).toEqual([
      ['any_of', 'Java:required', 'Kotlin:required'],
      ['all_of', 'Terraform:required'],
      ['all_of', 'Kafka:preferred'],
    ]);
  });

  it('tells the model every limit on the number of things in a posting', () => {
    expect(schema.safeParse(answer(MAX_LIST_ITEMS, MAX_LIST_ITEMS)).success).toBe(true);
    expect(schema.safeParse(answer(MAX_LIST_ITEMS + 1, 0)).success).toBe(false);
    expect(schema.safeParse(answer(0, MAX_LIST_ITEMS + 1)).success).toBe(false);
    expect(system).toContain(
      '100 items in "required", as many in "preferred", and 40 quotes for an item',
    );
  });
});

// one long item, such as a whole sentence taken for a term, must not cost the reading of the posting
describe('a reply with something that is only too long', () => {
  const words = (count: number) => Array(count).fill('word').join(' ');
  const reply = (part: object, more: object = {}) =>
    schema.parse({ ...answer(0, 0), ...more, required: [{ ...item, ...part }] });
  const term = (value: string) => reply({ term: value }).required[0]!.term;

  it('cuts a term, a title and a company at the last whole word that fits, and says so', () => {
    const { title, company, required } = reply(
      { term: words(60) },
      { title: words(60), company: words(60) },
    );

    for (const cut of [required[0]!.term, title, company]) {
      expect(cut).toBe(`${words(40)}…`);
      expect(cut).toHaveLength(200);
    }
  });

  it('leaves what fits as it is, and cuts a single long word between two characters', () => {
    expect(term('x'.repeat(200))).toBe('x'.repeat(200));
    expect(term('x'.repeat(201))).toBe(`${'x'.repeat(199)}…`);
    expect(term(`${'x'.repeat(198)}😀😀`)).toBe(`${'x'.repeat(198)}…`);
  });

  it('refuses a value of the wrong kind as before', () => {
    for (const part of [{ term: 5 }, { sourceQuotes: [5] }, { sourceQuotes: 'Go' }]) {
      const reply = { ...answer(0, 0), required: [{ ...item, ...part }] };
      expect(schema.safeParse(reply).success).toBe(false);
    }
  });

  it('still refuses a term that says nothing', () => {
    expect(() => term('  ')).toThrow('must not be empty');
  });

  it('leaves out a quote that is too long, and the quotes after the most that are kept', () => {
    const quotes = (sourceQuotes: string[]) => reply({ sourceQuotes }).required[0]!.sourceQuotes;
    const many = Array.from({ length: 41 }, (_, i) => `quote ${i}`);

    expect(quotes([words(300), 'Go'])).toEqual(['Go']);
    expect(quotes(many)).toEqual(many.slice(0, 40));
  });

  it('lists a requirement that is left without a quote as one that could not be checked', () => {
    const output = reply({ sourceQuotes: [words(300)] });

    expect(readAnalysis(output, words(300), [])).toMatchObject({
      groups: [],
      dropped: [{ term: 'Go', quotes: [] }],
    });
  });

  it('keeps two long requirements apart, though they are cut to the same words', () => {
    const asked = (end: string) => ({
      ...item,
      term: `${words(50)} ${end}`,
      sourceQuotes: [`${words(50)} ${end}`],
    });
    const output = schema.parse({ ...answer(0, 0), required: [asked('one'), asked('two')] });
    const posting = `${words(50)} one. ${words(50)} two.`;

    const { groups } = readAnalysis(output, posting, []);

    expect(groups.flatMap(({ items }) => items.map((found) => found.sourceQuotes))).toEqual([
      [`${words(50)} one`],
      [`${words(50)} two`],
    ]);
  });

  it('asks for a short term', () => {
    expect(system).toContain('at most about ten words');
  });
});
