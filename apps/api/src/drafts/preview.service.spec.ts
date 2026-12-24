import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ResumeDocument } from '@resumetailor/shared';
import { resume } from '../../test/support/resume.js';
import type { Db } from '../db/client.js';
import { RenderBusyError, RenderPool } from '../render/render-pool.js';
import type { RenderService } from '../render/render.service.js';
import { RenderError } from '../render/typst.js';
import { PreviewService } from './preview.service.js';

const id = randomUUID();
const document = resume([]);
const draft = (revision: number) => [{ revision, document }];
const pages = (text: string) => ({ pages: [text], pageCount: 1, overflow: null });

// A database whose reads are answered by hand, in any order
function reads() {
  const waiting: ((rows: unknown[]) => void)[] = [];
  const where = () => new Promise<unknown[]>((resolve) => waiting.push(resolve));
  const db = { select: () => ({ from: () => ({ where }) }) } as unknown as Db;
  return { db, waiting };
}
const answering = (rows: unknown[]) =>
  ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as unknown as Db;
const rendering = (renderSvg: RenderService['renderSvg']) =>
  ({ renderSvg }) as unknown as RenderService;
const at = (revision: number) => rendering(async () => pages(`revision ${revision}`));

it('answers with the pages and the revision of the document that was rendered', async () => {
  const { db, waiting } = reads();
  const seen: [ResumeDocument, string | undefined][] = [];
  const previews = new PreviewService(
    db,
    rendering(async (doc, { key } = {}) => {
      seen.push([doc, key]);
      return pages('one');
    }),
  );

  const answer = previews.preview(id);
  waiting[0]!(draft(3));

  expect(await answer).toEqual({ revision: 3, ...pages('one') });
  expect(seen).toEqual([[document, id]]);
});

it('knows no draft that there is none of', async () => {
  const previews = new PreviewService(answering([]), at(1));

  await expect(previews.preview(id)).rejects.toThrow(NotFoundException);
});

it('gives the newer of two previews its pages, though the older one reads last', async () => {
  const { db, waiting } = reads();
  const rendered: number[] = [];
  const previews = new PreviewService(
    db,
    rendering(async () => {
      rendered.push(1);
      return pages('newer');
    }),
  );

  const older = previews.preview(id);
  const newer = previews.preview(id);
  waiting[1]!(draft(2));

  expect(await newer).toMatchObject({ revision: 2, pages: ['newer'] });
  waiting[0]!(draft(1));
  await expect(older).rejects.toThrow(new ConflictException('A newer preview replaced this one'));
  expect(rendered).toHaveLength(1);
});

it('keeps the previews of different drafts apart', async () => {
  const previews = new PreviewService(answering(draft(1)), at(1));

  const both = await Promise.all([previews.preview(id), previews.preview(randomUUID())]);

  expect(both).toHaveLength(2);
});

it('stops the render of an older preview for a newer one', async () => {
  const pool = new RenderPool();
  const releases: (() => void)[] = [];
  const previews = new PreviewService(
    answering(draft(1)),
    rendering((_, { key } = {}) =>
      pool.run(key!, async (signal) => {
        await new Promise<void>((resolve) => {
          releases.push(resolve);
          signal.addEventListener('abort', () => resolve());
        });
        return pages('held');
      }),
    ),
  );

  const older = previews.preview(id);
  const refused = expect(older).rejects.toThrow(
    new ConflictException('A newer preview replaced this one'),
  );
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  const newer = previews.preview(id);
  await refused;
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  releases[1]!();

  expect(await newer).toMatchObject({ pages: ['held'] });
});

it('says that it is busy when too many previews are waiting', async () => {
  const previews = new PreviewService(
    answering(draft(1)),
    rendering(async () => {
      throw new RenderBusyError();
    }),
  );

  await expect(previews.preview(id)).rejects.toThrow(
    new ServiceUnavailableException('Too many resumes are being rendered. Try again in a moment.'),
  );
});

it.each([
  [new RenderError('The resume is too large to preview'), 'The resume is too large to preview'],
  [new Error('error: Robin Sample wrote this'), 'The resume could not be rendered'],
])('fails with a plain message and logs nothing', async (error, message) => {
  const logged = (['log', 'error', 'warn', 'debug'] as const).map((level) =>
    vi.spyOn(Logger.prototype, level),
  );
  const previews = new PreviewService(
    answering(draft(1)),
    rendering(async () => {
      throw error;
    }),
  );

  const failed: unknown = await previews.preview(id).catch((thrown: unknown) => thrown);

  expect(failed).toBeInstanceOf(InternalServerErrorException);
  expect((failed as InternalServerErrorException).getResponse()).toEqual({
    statusCode: 500,
    error: 'Internal Server Error',
    message,
  });
  expect((failed as InternalServerErrorException).cause).toBeUndefined();
  for (const spy of logged) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
});
