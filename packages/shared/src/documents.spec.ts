import { randomUUID } from 'node:crypto';
import { MAX_UNIT_FACTS, ResumeDocument, Unit } from './documents.js';

const unit = (part: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  revision: 1,
  kind: 'bullet',
  text: 'Cut page load time by 30%',
  supportingFactRevisionIds: [randomUUID()],
  ...part,
});
const entry = (part: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  containerId: randomUUID(),
  title: 'Engineer',
  org: 'Example Works',
  dates: { start: '2020-01', end: 'present' },
  units: [unit()],
  ...part,
});
const section = (part: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  heading: 'Experience',
  entries: [entry()],
  ...part,
});
const document = (part: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  header: {
    name: 'Alex Example',
    emails: ['alex@example.com'],
    phones: [],
    addressLines: [],
    urls: [],
  },
  sections: [section()],
  pageTarget: 1,
  ...part,
});

const uuids = (count: number) => Array.from({ length: count }, () => randomUUID());
const accepts = (value: unknown) => ResumeDocument.safeParse(value).success;

describe('Unit', () => {
  it('takes the three kinds, and at most the stated limits', () => {
    for (const kind of ['bullet', 'summary', 'skill_item']) {
      expect(Unit.safeParse(unit({ kind })).success, kind).toBe(true);
    }
    expect(Unit.safeParse(unit({ text: 'a'.repeat(1000) })).success).toBe(true);
    expect(Unit.safeParse(unit({ supportingFactRevisionIds: uuids(MAX_UNIT_FACTS) })).success).toBe(
      true,
    );
    for (const bad of [
      { kind: 'paragraph' },
      { text: 'a'.repeat(1001) },
      { text: '  ' },
      { text: 'a\u0000b' },
      { revision: 0 },
      { revision: 1.5 },
      { revision: 2_147_483_648 },
      { id: 'one' },
      { supportingFactRevisionIds: uuids(MAX_UNIT_FACTS + 1) },
    ]) {
      expect(Unit.safeParse(unit(bad)).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
  });
});

describe('ResumeDocument', () => {
  it('has one page or two', () => {
    expect(accepts(document({ pageTarget: 1 }))).toBe(true);
    expect(accepts(document({ pageTarget: 2 }))).toBe(true);
    for (const pageTarget of [0, 3, '1']) {
      expect(accepts(document({ pageTarget })), String(pageTarget)).toBe(false);
    }
  });

  it('takes an entry without a container, title or dates', () => {
    const bare = entry({ containerId: null, title: null, org: null, dates: null });
    expect(accepts(document({ sections: [section({ entries: [bare] })] }))).toBe(true);
  });

  it('takes a link on an entry, none, and a document from before there was one', () => {
    const linked = (url: unknown) =>
      accepts(document({ sections: [section({ entries: [entry({ url })] })] }));
    expect(linked('https://example.org/alex')).toBe(true);
    expect(linked('http://example.org')).toBe(true);
    expect(linked(null)).toBe(true);
    expect(accepts(document())).toBe(true);
    for (const url of [
      'javascript:alert(1)',
      'mailto:alex@example.com',
      'https://alex:secret@example.org',
      'example.org',
      `https://example.org/${'a'.repeat(500)}`,
    ]) {
      expect(linked(url), url.slice(0, 40)).toBe(false);
    }
  });

  it('needs the name in the header', () => {
    expect(
      accepts(document({ header: { emails: [], phones: [], addressLines: [], urls: [] } })),
    ).toBe(false);
  });

  it('limits its sections, entries, units and headings', () => {
    const many = <T>(count: number, make: () => T) => Array.from({ length: count }, make);
    expect(accepts(document({ sections: many(12, () => section({ entries: [] })) }))).toBe(true);
    expect(accepts(document({ sections: many(13, () => section({ entries: [] })) }))).toBe(false);
    for (const [count, ok] of [
      [30, true],
      [31, false],
    ] as const) {
      const entries = many(count, () => entry({ units: [] }));
      expect(accepts(document({ sections: [section({ entries })] })), `${count} entries`).toBe(ok);
    }
    for (const [count, ok] of [
      [40, true],
      [41, false],
    ] as const) {
      const sections = [section({ entries: [entry({ units: many(count, () => unit()) })] })];
      expect(accepts(document({ sections })), `${count} units`).toBe(ok);
    }
    expect(accepts(document({ sections: [section({ heading: 'a'.repeat(101) })] }))).toBe(false);
  });

  it('uses no id twice', () => {
    const id = randomUUID();
    for (const sections of [
      [section({ id, entries: [] }), section({ id, entries: [] })],
      [section({ entries: [entry({ id }), entry({ id })] })],
      [section({ entries: [entry({ units: [unit({ id }), unit({ id })] })] })],
      [section({ entries: [entry({ units: [unit({ id })] })] }), section({ id, entries: [] })],
    ]) {
      expect(accepts(document({ sections }))).toBe(false);
    }
  });
});
