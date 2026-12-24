import { entry, resume, section, unit } from '../../test/support/resume.js';
import { formatDates, resumeView } from './resume-view.js';

it.each([
  [{ start: '2024-05', end: 'present' }, 'May 2024 – Present'],
  [{ start: null, end: '2026-12' }, 'Dec. 2026'],
  [{ start: '2021', end: '2022-06' }, '2021 – Jun. 2022'],
  [{ start: '2023', end: '2023' }, '2023'],
  [{ start: '2024-09', end: null }, 'Sep. 2024'],
  [{ start: null, end: null }, null],
  [null, null],
])('writes %o as %s', (period, written) => {
  expect(formatDates(period)).toBe(written);
});

const blocksOf = (...args: Parameters<typeof entry>[0][]) =>
  resumeView(resume([section('Experience', ...args.map((parts) => entry(parts)))])).sections[0]!
    .blocks;

it('puts the employer and the dates over the title of a single entry', () => {
  const blocks = blocksOf({
    org: 'Northwind',
    title: 'Developer',
    dates: { start: '2024', end: 'present' },
  });

  expect(blocks).toMatchObject([
    { type: 'head', left: 'Northwind', right: '2024 – Present' },
    { type: 'sub', left: 'Developer', right: null },
  ]);
});

it('names an employer of neighbouring entries once, and dates each title', () => {
  const at = (title: string, year: string) => ({
    org: 'Northwind',
    title,
    dates: { start: year, end: year },
  });
  const blocks = blocksOf(at('Lead', '2025'), at('Developer', '2024'), {
    org: 'Contoso',
    title: 'Intern',
  });

  expect(blocks.map((b) => ('left' in b ? [b.type, b.left, b.right] : [b.type]))).toEqual([
    ['head', 'Northwind', null],
    ['sub', 'Lead', '2025'],
    ['sub', 'Developer', '2024'],
    ['head', 'Contoso', null],
    ['sub', 'Intern', null],
  ]);
});

it('marks each further title under the same employer', () => {
  const at = (org: string, title: string) => ({ org, title });

  const blocks = blocksOf(
    at('Northwind', 'Lead'),
    at('Northwind', 'Developer'),
    at('Northwind', 'Intern'),
    at('Contoso', 'Clerk'),
  );

  expect(blocks.flatMap((b) => ('further' in b && b.further ? [b.left] : []))).toEqual([
    'Developer',
    'Intern',
  ]);
});

it('leads with the title where there is no organisation', () => {
  expect(blocksOf({ title: 'Trail Map', dates: { start: '2023', end: '2023' } })).toMatchObject([
    { type: 'head', left: 'Trail Map', right: '2023' },
  ]);
});

it('writes skills as one line, with their label when they are grouped', () => {
  const skills = () => ['SQL', 'Bash'].map((skill) => unit(skill, 'skill_item'));

  expect(blocksOf({ title: 'Languages', units: skills() }, { units: skills() })).toMatchObject([
    { type: 'skills', label: 'Languages', items: [{ text: 'SQL' }, { text: 'Bash' }] },
    { type: 'skills', label: null },
  ]);
});

it('keeps bullets and paragraphs in their order', () => {
  const blocks = blocksOf({
    units: [unit('one'), unit('two'), unit('three', 'summary'), unit('four')],
  });

  expect(blocks.map((block) => block.type)).toEqual(['list', 'text', 'list']);
});

it('drops empty sections and entries', () => {
  const view = resumeView(
    resume([
      section('Awards'),
      section('Volunteering', entry()),
      section('Work', entry({ title: 'x' })),
    ]),
  );

  expect(view.sections.map(({ heading }) => heading)).toEqual(['WORK']);
});

it('gives a very long word places to break, between whole characters', () => {
  const word = 'e\u0301'.repeat(100);
  const [block] = blocksOf({ units: [unit(word)] });
  const shown = (block as { items: { text: string }[] }).items[0]!.text;

  expect(shown.split('\u200b').length).toBeGreaterThan(3);
  expect(shown.split('\u200b').every((part) => part.length % 2 === 0)).toBe(true);
  expect(shown.replaceAll('\u200b', '')).toBe(word);
});

it('leaves out characters that are not seen, such as soft hyphens and marks of direction', () => {
  const [block] = blocksOf({ units: [unit('demon\u00adstrated \u202ereversed\u202c te\u200bxt')] });

  expect((block as { items: { text: string }[] }).items[0]!.text).toBe(
    'demonstrated reversed text',
  );
});

const contactsShown = (url: string) =>
  resumeView(
    resume([], {
      header: { name: 'Robin Sample', emails: [], phones: [], addressLines: [], urls: [url] },
    }),
  ).contacts;

it('leaves a web address that fits its line whole', () => {
  const url = `https://www.example.org/in/${'robin-sample-'.repeat(4)}developer`;

  expect(url.length).toBeGreaterThan(70);
  expect(contactsShown(url)).toEqual([url]);
});

it('gives a web address that is wider than the page places to break', () => {
  const [shown] = contactsShown(`https://example.org/${'a'.repeat(200)}`);

  expect(shown!.split('\u200b').length).toBeGreaterThan(5);
});
