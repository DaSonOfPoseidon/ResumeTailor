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
    expect(postingAnalysisTask).toMatchObject({ promptVersion: 3, schemaVersion: 2 });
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
