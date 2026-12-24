import { postingAnalysisTask } from './posting-analysis.js';

const { system, schema } = postingAnalysisTask;
const posting = /An example\. The posting "(.+?)" gives four groups:/.exec(system)![1]!;
const lines = system.split('gives four groups:\n')[1]!.split('\n');

describe('postingAnalysisTask', () => {
  it('asks for the preferred points as much as the required ones', () => {
    expect(system).toContain('Go through the whole posting to its end.');
    expect(postingAnalysisTask.promptVersion).toBe(2);
  });

  it('shows an example that its own schema takes, with every field written out', () => {
    const groups = lines.map((line) => JSON.parse(line) as unknown);
    const { groups: parsed } = schema.parse({ title: '', company: '', groups });

    expect(parsed.map(({ items }) => items.map(({ term }) => term))).toEqual([
      ['Java', 'Kotlin'],
      ['Terraform'],
      ['Kafka', 'RabbitMQ'],
      ['Public speaking'],
    ]);
    for (const { sourceQuotes } of parsed.flatMap(({ items }) => items)) {
      expect(sourceQuotes).toHaveLength(1);
      expect(posting).toContain(sourceQuotes[0]);
    }
  });
});
