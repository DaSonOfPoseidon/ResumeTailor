import type { ContactInfo } from '@resumetailor/shared';
import { and, asc, eq, exists, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { profile } from '../db/schema/facts.js';
import { storedFile } from '../db/schema/files.js';
import { workflowRun } from '../db/schema/workflow.js';
import type { Redaction } from './redact.js';

const LISTS = ['emails', 'phones', 'addressLines', 'urls'] as const;

// Every contact detail that the user confirmed: the profile's, and those of each imported file, which the
// profile need not hold. A fact can come from any of the files, so all of them are taken out of what an
// external model gets. The name of `own`, or else the profile's, is the main one. Null if there are none.
export async function confirmedContacts(
  db: Db | Tx,
  own: ContactInfo | null = null,
): Promise<Redaction | null> {
  const [saved] = await db.select({ contact: profile.contact }).from(profile);
  // an upload whose import never started holds a guess, which nobody confirmed
  const files = await db
    .select({ contact: sql<ContactInfo>`${storedFile.extraction}->'contact'` })
    .from(storedFile)
    .where(
      and(
        eq(storedFile.kind, 'import_source'),
        exists(
          db
            .select({ id: workflowRun.id })
            .from(workflowRun)
            .where(and(eq(workflowRun.kind, 'import'), eq(workflowRun.subjectId, storedFile.id))),
        ),
      ),
    )
    .orderBy(asc(storedFile.createdAt), asc(storedFile.id));
  const all = [own, saved?.contact, ...files.map(({ contact }) => contact)].filter(
    (contact) => contact != null,
  );
  if (all.length === 0) {
    return null;
  }
  const [name, ...otherNames] = new Set(
    all.flatMap((contact) => (contact.name?.trim() ? [contact.name.trim()] : [])),
  );
  const lists = LISTS.map((key) => [
    key,
    [...new Set(all.flatMap((contact) => contact[key] ?? []))],
  ]);
  return {
    name,
    otherNames,
    ...(Object.fromEntries(lists) as Pick<ContactInfo, (typeof LISTS)[number]>),
  };
}
