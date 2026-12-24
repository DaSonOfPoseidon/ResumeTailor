import { entry, resume, section, unit } from '../../test/support/resume.js';
import { compareText } from './extraction-check.js';

const all = () => true;
const HEADER =
  'Robin Sample\nrobin.sample@example.org | +1 202 555 0147 | Springfield, USA | https://example.org/robin\n';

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

it('counts a text that the fonts cannot draw as missing', () => {
  const report = compareText(
    `${HEADER}${BODY}• C\n• Fixed the printer\n`,
    doc,
    (text) => text !== 'Fixed the printer',
  );

  expect(report).toMatchObject({ ok: false, missing: [units[2]!.id] });
});
