import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { templateVersion } from '../db/schema/templates.js';
import { DB } from '../jobs/jobs.module.js';
import { RENDERER_VERSION } from './typst.js';

export const TEMPLATE = { name: 'resume', number: 1 };

// relative to apps/api/{src,dist}/render
const FILE = new URL('../../templates/resume/v1/resume.typ', import.meta.url);

export const templateSource = () => readFile(FILE, 'utf8');

// Records the template that is rendered with. What a number stands for never changes, so that a resume can be
// traced to the source it was rendered with: a changed file needs a new one.
export async function syncTemplate(
  db: Db,
  { name, number }: typeof TEMPLATE,
  source: string,
): Promise<void> {
  const sha256 = createHash('sha256').update(source).digest('hex');
  await db
    .insert(templateVersion)
    .values({ name, number, source, sha256, rendererVersion: RENDERER_VERSION })
    .onConflictDoNothing();
  const [row] = await db
    .select({ sha256: templateVersion.sha256 })
    .from(templateVersion)
    .where(and(eq(templateVersion.name, name), eq(templateVersion.number, number)));
  if (row!.sha256 !== sha256) {
    throw new Error(`Template ${name} v${number} changed without a new version number`);
  }
}

@Injectable()
export class TemplateSync implements OnModuleInit {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onModuleInit(): Promise<void> {
    await syncTemplate(this.db, TEMPLATE, await templateSource());
  }
}
