import type { ContactInfo } from '@resumetailor/shared';
import type { Db } from '../../src/db/client.js';
import { storedFile } from '../../src/db/schema/files.js';
import { workflowRun } from '../../src/db/schema/workflow.js';

// An imported file whose contact details the user confirmed. With `started` false it was only uploaded.
export async function importedFile(db: Db, contact: ContactInfo, started = true): Promise<void> {
  const [file] = await db
    .insert(storedFile)
    .values({
      kind: 'import_source',
      mime: 'application/pdf',
      bytes: Buffer.from('x'),
      sha256: 'x',
      size: 1,
      extraction: { text: 'x', contact },
    })
    .returning({ id: storedFile.id });
  if (started) {
    await db
      .insert(workflowRun)
      .values({ kind: 'import', subjectId: file!.id, status: 'succeeded' });
  }
}
