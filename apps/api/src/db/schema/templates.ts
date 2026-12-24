import { integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

// Every version of a resume template that the app has rendered with. A row never changes.
export const templateVersion = pgTable(
  'template_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    number: integer('number').notNull(),
    source: text('source').notNull(),
    sha256: text('sha256').notNull(),
    // the renderer when the version was first seen, as a record
    rendererVersion: text('renderer_version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('template_version_name_number_key').on(table.name, table.number)],
);
