import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { ContactInfo } from '@resumetailor/shared';
import { z } from 'zod';
import { zjsonb } from '../zjsonb.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

// What was read from an uploaded resume. `contact` is the guess at first, and what the user confirmed once
// the import started.
export const Extraction = z.object({ text: z.string(), contact: ContactInfo });

export const storedFileKindEnum = pgEnum('stored_file_kind', ['import_source', 'version_pdf']);

export const storedFile = pgTable(
  'stored_file',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: storedFileKindEnum('kind').notNull(),
    mime: text('mime').notNull(),
    bytes: bytea('bytes').notNull(),
    sha256: text('sha256').notNull(),
    size: integer('size').notNull(),
    pageCount: integer('page_count'),
    extraction: zjsonb('extraction', Extraction),
    // a file of a finalized version can't be changed or deleted (db/immutability.ts)
    versionOwned: boolean('version_owned').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('stored_file_size_check', sql`${table.size} = octet_length(${table.bytes})`)],
);
