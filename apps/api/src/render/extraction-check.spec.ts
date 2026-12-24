import { entry, resume, section, unit } from '../../test/support/resume.js';
import { compareText } from './extraction-check.js';

const all = () => true;
const HEADER =
  'Robin Sample\nrobin.sample@example.org | +1 202 555 0147 | Springfield, USA | example.org/robin\n';

const units = [unit('Ran efficient, user-friendly tests'), unit('C'), unit('Fixed the printer')];
const work = entry({
  org: 'Northwind',
  title: 'Developer',
  dates: { start: '2024', end: 'present' },
  units,
});
const experience = section('Experience', work);
const doc = resume([experience]);

const BODY =
  'EXPERIENCE\nNorthwind 2024 – Present\nDeveloper\n• Ran efficient, user-friendly tests\n';
const check = (text: string) => compareText(text, doc, all);

it('accepts ligatures, other spacing and a line that ends at a hyphen', () => {
  const text =
    HEADER +
    'EXPERIENCE\nNorthwind 2024 – Present\nDeveloper\n• Ran e\ufb03cient, user-\nfriendly   tests\n• C\n' +
    '• Fixed the\u200b printer\n\f';

  expect(check(text)).toMatchObject({ ok: true });
});

it.each([
  ['inside another word', '• Cleaned\n'],
  ['as a part of another name', '• C#\n'],
])('does not take a unit for found %s', (_, instead) => {
  const report = check(`${HEADER}${BODY}${instead}• Fixed the printer\n`);

  expect(report).toMatchObject({ ok: false, missing: [units[1]!.id] });
});

it('names a missing heading, entry line and contact detail', () => {
  const text = `${HEADER}${BODY}• C\n• Fixed the printer\n`;

  expect(check(text.replace('EXPERIENCE', ''))).toMatchObject({
    ok: false,
    noHeadings: [experience.id],
  });
  expect(check(text.replace('Developer', ''))).toMatchObject({ ok: false, missing: [work.id] });
  expect(check(text.replace('2024', '2023'))).toMatchObject({ ok: false, missing: [work.id] });
  expect(check(text.replace('+1 202 555 0147', ''))).toMatchObject({
    ok: false,
    contactFound: false,
  });
});

it('compares the contact line as it is shown, not as it is stored', () => {
  const text = `${HEADER}${BODY}• C\n• Fixed the printer\n`;

  expect(check(text)).toMatchObject({ ok: true, contactFound: true });
  // the domain of the email is not the web address
  expect(check(text.replace(' | example.org/robin', ''))).toMatchObject({ contactFound: false });
});

// one entry and nothing else under its heading
const only = (parts: Parameters<typeof entry>[0], lines: string) => {
  const one = entry({ units: [unit('Fixed the printer')], ...parts });
  const text = `${HEADER}EXPERIENCE\n${lines}• Fixed the printer\n`;
  return { id: one.id, report: compareText(text, resume([section('Experience', one)]), all) };
};

it('does not take the words of the organisation for a title that is not shown', () => {
  const { id, report } = only({ org: 'Developer Tools', title: 'Developer' }, 'Developer Tools\n');

  expect(report).toMatchObject({ ok: false, missing: [id] });
});

it('needs a place of its own for each part of one line', () => {
  const parts = { org: 'Class of 2024', dates: { start: '2024', end: '2024' } };

  const without = only(parts, 'Class of 2024\n');

  expect(without.report).toMatchObject({ ok: false, missing: [without.id] });
  expect(only(parts, 'Class of 2024 2024\n').report).toMatchObject({ ok: true });
});

it('reads the parts of one line in any order, even where one holds another', () => {
  const parts = { org: 'May', dates: { start: '2024-05', end: null } };

  expect(only(parts, 'May May 2024\n').report).toMatchObject({ ok: true });
  expect(only(parts, 'May 2024 May\n').report).toMatchObject({ ok: true });
});

it('needs the lines over an entry in their order', () => {
  const swapped = BODY.replace(
    'Northwind 2024 – Present\nDeveloper',
    'Developer\nNorthwind 2024 – Present',
  );

  const report = check(`${HEADER}${swapped}• C\n• Fixed the printer\n`);

  expect(report).toMatchObject({ ok: false, missing: [], outOfOrder: [work.id] });
});

it('counts a text that the fonts cannot draw as missing', () => {
  const report = compareText(
    `${HEADER}${BODY}• C\n• Fixed the printer\n`,
    doc,
    (text) => text !== 'Fixed the printer',
  );

  expect(report).toMatchObject({ ok: false, missing: [units[2]!.id] });
});
