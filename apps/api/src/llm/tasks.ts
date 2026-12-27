import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import { promptVersion } from '../db/schema/models.js';

export type TaskDef<I = never, O extends z.ZodTypeAny = z.ZodTypeAny> = {
  name: string;
  promptVersion: number;
  schemaVersion: number;
  schema: O;
  system: string;
  buildPrompt: (input: I) => string;
  // no model outside the network gets this task's input, as a fallback either
  localOnly?: boolean;
};

// A task is a named prompt with a versioned output schema. Change the prompt or the schema and you
// bump its version (promptVersion for either, schemaVersion for the schema), so cached results and the audit trail never mix two meanings under one version.
export function defineTask<I, O extends z.ZodTypeAny>(def: TaskDef<I, O>): TaskDef<I, O> {
  return def;
}

// What is stored (and hashed) as the task's template: the system prompt plus the source of the code that
// builds the user prompt. Whitespace is kept, because whitespace inside a prompt is part of the prompt.
function templateOf(task: TaskDef<never>): string {
  return `${task.system}\n---\n${task.buildPrompt.toString().replaceAll('\r\n', '\n')}`;
}

// Records each task's (name, version) in prompt_version on startup. A prompt or schema version that
// changed without a promptVersion bump is refused.
export async function syncPromptVersions(db: Db, tasks: readonly TaskDef<never>[]): Promise<void> {
  for (const task of tasks) {
    const template = templateOf(task);
    const templateSha256 = createHash('sha256').update(template).digest('hex');
    const [existing] = await db
      .select()
      .from(promptVersion)
      .where(
        and(eq(promptVersion.taskName, task.name), eq(promptVersion.version, task.promptVersion)),
      );
    if (existing === undefined) {
      await db
        .insert(promptVersion)
        .values({
          taskName: task.name,
          version: task.promptVersion,
          schemaVersion: task.schemaVersion,
          template,
          templateSha256,
        })
        .onConflictDoNothing();
    } else if (existing.templateSha256 !== templateSha256) {
      throw new Error(`Prompt for ${task.name} changed without bumping promptVersion`);
    } else if (existing.schemaVersion !== task.schemaVersion) {
      // the row records which schema the prompt was used with, and it can't be changed
      throw new Error(`Output schema for ${task.name} changed without bumping promptVersion`);
    }
  }
}
