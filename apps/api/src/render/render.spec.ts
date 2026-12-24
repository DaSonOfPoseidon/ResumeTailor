import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResumeDocument } from '@resumetailor/shared';
import { testRenderTools } from '../../test/support/render-tools.js';
import { bullets, entry, resume, sampleResume, section, unit } from '../../test/support/resume.js';
import { RenderService } from './render.service.js';
import { RenderError, type RenderTools } from './typst.js';

let root: string;
let tools: RenderTools;
let service: RenderService;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'rt-render-spec-'));
  tools = { ...testRenderTools(), tmp: join(root, 'tmp') };
  mkdirSync(tools.tmp!);
  service = new RenderService(tools);
}, 600_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

// every render removes its folder, however it ends
afterEach(() => expect(readdirSync(tools.tmp!)).toEqual([]));

const onFile = (pdf: Buffer, program: string, ...args: string[]) => {
  const file = join(root, 'out.pdf');
  writeFileSync(file, pdf);
  return execFileSync(program, [...args, file, ...(program === 'pdftotext' ? ['-'] : [])], {
    encoding: 'utf8',
  });
};
const textOf = (pdf: Buffer) => onFile(pdf, 'pdftotext', '-raw');

const render = async (doc: ResumeDocument) => {
  const { bytes, pageCount } = await service.renderPdf(doc);
  return { bytes, pageCount, report: await service.checkExtraction(bytes, doc) };
};

const CLEAN = { ok: true, missing: [], outOfOrder: [], noHeadings: [], contactFound: true };

it('renders a whole resume on one page whose text reads back', async () => {
  const { bytes, pageCount, report } = await render(sampleResume());

  expect(pageCount).toBe(1);
  expect(report).toEqual(CLEAN);
  const text = textOf(bytes);
  expect(text).toContain('EXPERIENCE');
  expect(text).toContain('Mar. 2025 – Present');
  expect(text).toContain('Dec. 2026');
  expect(text).toContain('TypeScript; C#; Python; SQL; Bash');
  expect(text).toContain(
    'robin.sample@example.org | +1 202 555 0147 | Springfield, USA | example.org/robin',
  );
  // one employer is named once, over its four titles
  expect(text.match(/Northwind Fiber Cooperative/g)).toHaveLength(1);
});

// the addresses that can be clicked in the PDF
const linksOf = (pdf: Buffer) =>
  onFile(pdf, 'pdfinfo', '-url')
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/)[2]);

// the pages as pixels
const pixelsOf = (pdf: Buffer) => {
  const file = join(root, 'pixels.pdf');
  writeFileSync(file, pdf);
  return execFileSync('pdftoppm', ['-r', '60', file]);
};

it('links project names and the contact line, and looks as it would without', async () => {
  const project = (title: string, url: string | null) =>
    entry({ title, url, dates: { start: '2024', end: '2024' }, units: [unit(`Built ${title}`)] });
  const projects = [
    project('Trail Map', 'https://example.org/a map?q="1"&(x)#top'),
    project('Trail Map', 'https://example.org/#panic("x")'),
    project('Recipe Indexer', null),
  ];
  const skills = entry({
    title: 'Greenhouse Controller',
    url: 'https://example.org/greenhouse',
    units: [unit('MQTT', 'skill_item')],
  });
  const doc = resume([section('Projects', ...projects, skills)]);
  const unlinked = resume([], { sections: structuredClone(doc.sections) });
  unlinked.sections[0]!.entries.forEach((one) => (one.url = null));

  const { bytes, report } = await render(doc);

  expect(report).toEqual(CLEAN);
  expect(linksOf(bytes)).toEqual([
    'mailto:robin.sample@example.org',
    'https://example.org/robin',
    'https://example.org/a%20map?q=%221%22&(x)#top',
    'https://example.org/#panic(%22x%22)',
    'https://example.org/greenhouse',
  ]);
  const plain = (await service.renderPdf(unlinked)).bytes;
  expect(linksOf(plain)).toEqual(linksOf(bytes).slice(0, 2));
  expect(pixelsOf(bytes).equals(pixelsOf(plain))).toBe(true);
});

it('uses its own fonts and no other', async () => {
  const { bytes } = await service.renderPdf(sampleResume());

  const fonts = onFile(bytes, 'pdffonts')
    .trim()
    .split('\n')
    .slice(2)
    .map((line) => line.split(/\s+/)[0]!.replace(/^[A-Z]{6}\+/, ''));
  expect(new Set(fonts)).toEqual(
    new Set(['EBGaramond-Regular', 'EBGaramond-Bold', 'EBGaramond-Italic']),
  );
});

it('fails without its fonts instead of using others', async () => {
  const empty = join(root, 'no-fonts');
  mkdirSync(empty, { recursive: true });
  for (const fonts of [join(root, 'missing'), empty]) {
    const broken = new RenderService({ ...tools, fonts });

    await expect(broken.renderPdf(sampleResume())).rejects.toThrow(/fonts are missing/);
  }
});

it('shows Typst code and markup characters as the text they are', async () => {
  const texts = [
    '#read("/etc/passwd") and #sys.version stay as written, so does $x$',
    'Worked with # $ * _ @ \\ < > [ ] " \' ` ~ = - + / and // no comment /* here */',
    'C# and C++ for José, an efficient official saving $2M <label> @ref',
    '#include "data.json" *bold* _emph_ https://example.org/a',
  ];
  const doc = resume(
    [
      section(
        '#heading [x]',
        entry({ org: '#org $', title: '*title*', units: texts.map((t) => unit(t)) }),
      ),
    ],
    {
      header: {
        name: 'Robin #set "Sample" $x$',
        emails: ['robin_sample@example.org'],
        phones: [],
        addressLines: ['[Springfield] <USA>'],
        urls: [],
      },
    },
  );

  const { bytes, report } = await render(doc);

  expect(report).toEqual(CLEAN);
  const text = textOf(bytes).replace(/\s+/g, ' ');
  expect(text).toContain('#read("/etc/passwd") and #sys.version stay as written');
  expect(text).toContain('efficient official saving $2M <label> @ref');
  expect(text).not.toMatch(/root:|0\.15/);
});

// entries without a title, as many as it takes for `count` bullets of a line each
const listed = (count: number) => {
  const all = bullets(count);
  return Array.from({ length: Math.ceil(count / 40) }, (_, i) =>
    entry({ units: all.slice(i * 40, (i + 1) * 40) }),
  );
};
const fill = (count: number) => resume([section('Experience', ...listed(count))]);

it('leaves 3 pt more above each further title under the same employer', async () => {
  const job = (title: string, ...texts: string[]) =>
    entry({ org: 'Northwind', title, units: texts.map((text) => unit(text)) });
  const doc = resume([
    section('Experience', job('Lead', 'Alpha', 'Bravo'), job('Developer', 'Charlie')),
  ]);

  const { bytes } = await service.renderPdf(doc);

  const tops = new Map(
    Array.from(
      onFile(bytes, 'pdftotext', '-bbox').matchAll(/yMin="([\d.]+)"[^>]*>([^<]+)</g),
      ([, top, word]) => [word!, Number(top)],
    ),
  );
  const step = (from: string, to: string) => tops.get(to)! - tops.get(from)!;
  const usual = step('Alpha', 'Bravo');
  expect(step('Lead', 'Alpha')).toBeCloseTo(usual, 0);
  expect(step('Bravo', 'Developer') - usual).toBeCloseTo(3, 0);
});

it('counts pages at the exact fit and one line over, and names what runs over', async () => {
  let low = 1;
  let high = 200;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    const { pageCount } = await service.renderPdf(fill(middle));
    [low, high] = pageCount === 1 ? [middle, high] : [low, middle];
  }

  const exact = await service.renderSvg(fill(low));
  expect([exact.pageCount, exact.pages.length, exact.overflow]).toEqual([1, 1, null]);

  const doc = fill(high);
  const over = await service.renderSvg(doc);
  expect([over.pageCount, over.pages.length]).toEqual([2, 2]);
  const [only] = doc.sections;
  expect(over.overflow).toEqual({
    sectionId: only!.id,
    unitIds: [only!.entries.at(-1)!.units.at(-1)!.id],
  });
  expect(over.pages[0]).toMatch(/^<svg /);
  // two pages are what a target of 2 asks for
  expect((await service.renderSvg({ ...doc, pageTarget: 2 })).overflow).toBeNull();
}, 120_000);

it('names the first section that runs over and every unit past the target', async () => {
  const first = section('Experience', entry({ org: 'Northwind', units: bullets(20) }));
  const second = section('Projects', ...listed(60));
  const third = section('Skills', entry({ units: [unit('Docker', 'skill_item')] }));
  const doc = resume([first, second, third]);

  const { overflow, pageCount } = await service.renderSvg(doc);

  expect(pageCount).toBe(2);
  expect(overflow!.sectionId).toBe(second.id);
  const past = overflow!.unitIds;
  expect(past).not.toContain(first.entries[0]!.units.at(-1)!.id);
  expect(past).not.toContain(second.entries[0]!.units[0]!.id);
  expect(past).toContain(second.entries.at(-1)!.units.at(-1)!.id);
  expect(past.at(-1)).toBe(third.entries[0]!.units[0]!.id);
});

it('leaves out sections and entries with nothing in them', async () => {
  const doc = resume([
    section('Awards'),
    section('Volunteering', entry()),
    section('Experience', entry({ org: 'Northwind', units: [unit('Fixed the printer')] })),
  ]);

  const { bytes, report } = await render(doc);

  expect(report).toEqual(CLEAN);
  expect(textOf(bytes)).not.toMatch(/AWARDS|VOLUNTEERING/);
});

it('keeps a very long word on the page', async () => {
  const word = 'antidisestablishment'.repeat(20);
  const doc = resume([section('Experience', entry({ title: word, units: [unit(word)] }))]);

  const { report } = await render(doc);

  expect(report).toEqual(CLEAN);
});

it('renders 40 bullets, with hyphenated words at line ends', async () => {
  const doc = resume([
    section(
      'Experience',
      entry({
        org: 'Northwind',
        units: bullets(
          40,
          'Built state-of-the-art, end-to-end, user-friendly, low-latency, '.repeat(3),
        ),
      }),
    ),
  ]);

  const { report, pageCount } = await render(doc);

  expect(pageCount).toBeGreaterThan(1);
  expect(report).toEqual(CLEAN);
});

it('fails the check when the PDF lacks a unit, has another text or another order', async () => {
  const units = [unit('Fixed the printer'), unit('Painted the shed'), unit('Fed the cat')];
  const [first, second, third] = units;
  const work = entry({ org: 'Northwind', units });
  const doc = resume([section('Experience', work)]);
  const variant = async (changed: typeof units) => {
    const other = {
      ...doc,
      sections: [{ ...doc.sections[0]!, entries: [{ ...work, units: changed }] }],
    };
    const { bytes } = await service.renderPdf(other);
    return service.checkExtraction(bytes, doc);
  };

  expect(await variant([first!, third!])).toMatchObject({ ok: false, missing: [second!.id] });
  expect(await variant([first!, { ...second!, text: 'Painted the barn' }, third!])).toMatchObject({
    ok: false,
    missing: [second!.id],
  });
  expect(await variant([first!, third!, second!])).toMatchObject({
    ok: false,
    missing: [],
    outOfOrder: [third!.id],
  });
});

it('fails the check for characters that its fonts cannot draw', async () => {
  const units = [unit('Shipped the launch 🚀'), unit('Translated the menu')];
  const doc = resume([section('Experience', entry({ org: 'Northwind', units }))]);

  const { report } = await render(doc);

  expect(report).toMatchObject({ ok: false, missing: [units[0]!.id] });
});

const fake = (name: string, script: string) => {
  const file = join(root, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return file;
};

it('kills a render that hangs, and the next one works', async () => {
  const hanging = new RenderService({
    ...tools,
    typst: fake('hang', 'exec sleep 60'),
    timeoutMs: 500,
  });
  const started = Date.now();

  const attempts = [1, 2, 3].map(() => hanging.renderPdf(sampleResume()));

  // together: two of them run at once, and either may fail first, which is unhandled until something awaits it
  await Promise.all(attempts.map((attempt) => expect(attempt).rejects.toThrow(/took too long/)));
  expect(Date.now() - started).toBeLessThan(8_000);
  await expect(service.renderPdf(sampleResume())).resolves.toMatchObject({ pageCount: 1 });
});

it('gives a whole render one time limit, not each run of Typst', async () => {
  const script = [
    'sleep 0.7',
    `if [ "$1" = eval ]; then echo '[{"value":{"pages":1},"page":1}]'; else : > out.pdf; fi`,
  ].join('\n');
  const slow = new RenderService({ ...tools, typst: fake('slow', script), timeoutMs: 1200 });

  await expect(slow.renderPdf(sampleResume())).rejects.toThrow(/took too long/);
});

it('refuses preview pages that are too large together, though each is not', async () => {
  const script = [
    `if [ "$1" = eval ]; then echo '[{"value":{"pages":20},"page":20}]'; exit; fi`,
    'for page in $(seq 20); do head -c 2000000 /dev/zero > "page-$page.svg"; done',
  ].join('\n');
  const wordy = new RenderService({ ...tools, typst: fake('wordy', script) });

  await expect(wordy.renderSvg(sampleResume())).rejects.toThrow(/too large to preview/);
});

it('keeps what a failed render printed out of its error', async () => {
  const failing = new RenderService({
    ...tools,
    typst: fake('fail', 'echo "error: Robin Sample" >&2; exit 1'),
  });

  const error = await failing.renderPdf(sampleResume()).then(
    () => null,
    (thrown: unknown) => thrown,
  );

  expect(error).toBeInstanceOf(RenderError);
  expect(String((error as Error).stack)).not.toContain('Robin');
});

it('cancels an older preview for the same draft', async () => {
  const older = service.renderSvg(sampleResume(), { key: 'draft-1' });
  const newer = service.renderSvg(sampleResume(), { key: 'draft-1' });

  await expect(older).rejects.toThrow(/newer preview/);
  await expect(newer).resolves.toMatchObject({ pageCount: 1, overflow: null });
});
