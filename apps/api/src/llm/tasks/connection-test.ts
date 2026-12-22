import { z } from 'zod';
import { defineTask } from '../tasks.js';

const schema = z.object({ ok: z.literal(true), echo: z.string() });

// The smallest possible task: Settings uses it to check that a model answers and obeys the schema
export const connectionTestTask = defineTask<{ echo: string }, typeof schema>({
  name: 'connection_test',
  promptVersion: 1,
  schemaVersion: 1,
  schema,
  system: 'You are a connection test. Reply only with the JSON object that was asked for.',
  buildPrompt: (input) =>
    `Reply with a JSON object {"ok": true, "echo": "<the text below, unchanged>"}.\n\nText: ${input.echo}`,
});
