import { findOverflow, type Mark } from './overflow.js';

const mark = (section: string, unit: string | null, page: number): Mark => ({
  section,
  unit,
  page,
});

it('says nothing when the pages are within the target', () => {
  expect(findOverflow([mark('a', 'u', 1)], 1, 1)).toBeNull();
  expect(findOverflow([mark('a', 'u', 2)], 2, 2)).toBeNull();
});

it('names the first section past the target and the units past it', () => {
  const marks = [mark('a', 'u1', 1), mark('b', null, 2), mark('b', 'u2', 2), mark('c', 'u3', 3)];

  expect(findOverflow(marks, 3, 1)).toEqual({ sectionId: 'b', unitIds: ['u2', 'u3'] });
  expect(findOverflow(marks, 3, 2)).toEqual({ sectionId: 'c', unitIds: ['u3'] });
});

it('names the last section when a page too many holds no part of it', () => {
  expect(findOverflow([mark('a', 'u1', 1), mark('b', 'u2', 1)], 2, 1)).toEqual({
    sectionId: 'b',
    unitIds: [],
  });
});
