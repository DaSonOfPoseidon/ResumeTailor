import { entry, resume, section } from '../../test/support/resume.js';
import { RenderService } from './render.service.js';

// the first read of the template is the slower one, as a disk may answer
let reads = 0;
vi.mock('./template-sync.js', () => ({
  templateSource: () =>
    new Promise<string>((resolve) => setTimeout(() => resolve('x'), reads++ === 0 ? 50 : 1)),
}));
vi.mock('./typst.js', async (original) => ({
  ...(await original<typeof import('./typst.js')>()),
  compileSvg: () => Promise.resolve({ pages: [], pageCount: 1, marks: [] }),
}));

it('keeps the preview that was asked for last, however long the older one takes to start', async () => {
  const service = new RenderService({ typst: 'typst', fonts: 'fonts' });
  const doc = resume([section('Experience', entry({ title: 'Developer' }))]);

  const older = service.renderSvg(doc, { key: 'draft' });
  const newer = service.renderSvg(doc, { key: 'draft' });

  await expect(older).rejects.toThrow(/newer preview/);
  await expect(newer).resolves.toMatchObject({ pageCount: 1 });
});
