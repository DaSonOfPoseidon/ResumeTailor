import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { NOT_STARTED, ProcessLimitError, runProcess } from '../common/limited-process.js';
import type { Mark } from './overflow.js';

// The version that ops/fetch-render-tools.sh pins. The tests ask the binary for it, and compose.spec.ts holds
// the Dockerfile's check of the image to it.
export const RENDERER_VERSION = 'typst 0.15.1';
export const FONT_FILES = {
  regular: 'EBGaramond-Regular.ttf',
  bold: 'EBGaramond-Bold.ttf',
  italic: 'EBGaramond-Italic.ttf',
  boldItalic: 'EBGaramond-BoldItalic.ttf',
};

const TIMEOUT_MS = 10_000;
const MEMORY_BYTES = 512 * 1024 * 1024;
// of what Typst prints and of each file it writes, and of all the preview pages together
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_PAGES = 20;

export type RenderTools = {
  typst: string;
  fonts: string;
  // where the folder of each render is made
  tmp?: string;
  // of one render, all its runs of Typst together
  timeoutMs?: number;
};

// what fetch-render-tools.sh put into `dir`
export const renderTools = (
  dir = process.env.RENDER_TOOLS_DIR ?? '/opt/render-tools',
): RenderTools => ({
  // absolute, because Typst runs in the folder of its render
  typst: resolve(dir, 'typst'),
  fonts: resolve(dir, 'fonts'),
});

// The message is for the user. It holds nothing that Typst printed, which may quote the document.
export class RenderError extends Error {
  constructor(message = 'The resume could not be rendered') {
    super(message);
    this.name = 'RenderError';
  }
}

// How many pages the document has, and on which page each of its parts ends
export type Layout = { pageCount: number; marks: Mark[] };

const QUERY = 'query(<rt>).map(mark => (value: mark.value, page: mark.location().page()))';

// Typst draws nothing where a font is missing, and only warns
async function checkFonts(tools: RenderTools): Promise<void> {
  try {
    await Promise.all(Object.values(FONT_FILES).map((name) => access(join(tools.fonts, name))));
  } catch {
    throw new RenderError('The resume fonts are missing');
  }
}

const tooSlow = () => new RenderError('Rendering the resume took too long');

// the folder of one render, and when it has to be done
type Run = { folder: string; deadline: number };

async function typst(
  tools: RenderTools,
  { folder, deadline }: Run,
  args: string[],
  signal?: AbortSignal,
): Promise<Buffer> {
  // no other folder or font than these, and none of the packages installed on the machine
  const fixed = [
    '--root',
    folder,
    '--font-path',
    tools.fonts,
    '--ignore-system-fonts',
    '--ignore-embedded-fonts',
    '--package-path',
    folder,
    '--package-cache-path',
    folder,
  ];
  const timeoutMs = deadline - Date.now();
  if (timeoutMs <= 0) {
    throw tooSlow();
  }
  let result;
  try {
    result = await runProcess(tools.typst, [...args, ...fixed], {
      cwd: folder,
      timeoutMs,
      memoryBytes: MEMORY_BYTES,
      maxOutputBytes: MAX_BYTES,
      maxFileBytes: MAX_BYTES,
      maxErrorBytes: 4096,
      signal,
    });
  } catch (error) {
    if (error instanceof ProcessLimitError && error.limit === 'time') {
      throw tooSlow();
    }
    throw error;
  }
  if (result.code !== null && NOT_STARTED.includes(result.code)) {
    throw new Error('typst is not installed');
  }
  if (result.code !== 0 || result.stderr.includes('unknown font family')) {
    throw new RenderError();
  }
  return result.stdout;
}

// A folder of its own for one render, which holds all the files that the template may read, and is removed
// afterwards
async function inFolder<T>(
  tools: RenderTools,
  source: string,
  data: unknown,
  work: (run: Run) => Promise<T>,
): Promise<T> {
  await checkFonts(tools);
  const folder = await mkdtemp(join(tools.tmp ?? tmpdir(), 'rt-render-'));
  try {
    await writeFile(join(folder, 'main.typ'), source);
    await writeFile(join(folder, 'data.json'), JSON.stringify(data));
    return await work({ folder, deadline: Date.now() + (tools.timeoutMs ?? TIMEOUT_MS) });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function layout(tools: RenderTools, run: Run, signal?: AbortSignal): Promise<Layout> {
  const output = await typst(tools, run, ['eval', QUERY, '--in', 'main.typ'], signal);
  const found = JSON.parse(output.toString('utf8')) as {
    value: { pages: number } | { section: string; unit: string | null };
    page: number;
  }[];
  let pageCount = 0;
  const marks: Mark[] = [];
  for (const { value, page } of found) {
    if ('pages' in value) {
      pageCount = value.pages;
    } else {
      marks.push({ ...value, page });
    }
  }
  return { pageCount, marks };
}

export async function compilePdf(
  tools: RenderTools,
  source: string,
  data: unknown,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; pageCount: number }> {
  return inFolder(tools, source, data, async (run) => {
    await typst(tools, run, ['compile', '-j', '1', 'main.typ', 'out.pdf'], signal);
    const { pageCount } = await layout(tools, run, signal);
    return { bytes: await readFile(join(run.folder, 'out.pdf')), pageCount };
  });
}

export async function compileSvg(
  tools: RenderTools,
  source: string,
  data: unknown,
  signal?: AbortSignal,
): Promise<Layout & { pages: string[] }> {
  return inFolder(tools, source, data, async (run) => {
    const found = await layout(tools, run, signal);
    if (found.pageCount > MAX_PAGES) {
      throw new RenderError(`The resume is far too long: it has ${found.pageCount} pages`);
    }
    await typst(tools, run, ['compile', '-j', '1', 'main.typ', 'page-{p}.svg'], signal);
    const pages: string[] = [];
    let size = 0;
    for (let page = 1; page <= found.pageCount; page++) {
      const svg = await readFile(join(run.folder, `page-${page}.svg`));
      size += svg.length;
      if (size > MAX_BYTES) {
        throw new RenderError('The resume is too large to preview');
      }
      pages.push(svg.toString('utf8'));
    }
    return { ...found, pages };
  });
}
