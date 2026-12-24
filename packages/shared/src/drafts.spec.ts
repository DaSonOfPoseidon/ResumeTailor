import { randomUUID } from 'node:crypto';
import {
  AcceptSuggestionRequest,
  AddUnitRequest,
  DraftRevisionRequest,
  MoveUnitRequest,
  PageTargetRequest,
  SectionOrderRequest,
  UpdateUnitRequest,
} from './drafts.js';

const content = { text: '  Wrote a  sample tool ', supportingFactRevisionIds: [randomUUID()] };

describe('unit requests', () => {
  it('reads a text as one line', () => {
    expect(UpdateUnitRequest.parse({ ...content, expectedRevision: 1 })).toEqual({
      ...content,
      text: 'Wrote a sample tool',
      expectedRevision: 1,
    });
    expect(AddUnitRequest.parse({ ...content, expectedRevision: 1, kind: 'bullet' }).kind).toBe(
      'bullet',
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ['no revision', {}],
    ['a revision of 0', { expectedRevision: 0 }],
    ['a revision above an integer column', { expectedRevision: 2_147_483_648 }],
    ['an empty text', { expectedRevision: 1, text: '  ' }],
    ['a text too long', { expectedRevision: 1, text: 'x'.repeat(1001) }],
    ['an unpaired surrogate', { expectedRevision: 1, text: 'a \ud800' }],
    ['an id that is none', { expectedRevision: 1, supportingFactRevisionIds: ['1'] }],
    [
      'too many facts',
      { expectedRevision: 1, supportingFactRevisionIds: Array.from({ length: 101 }, randomUUID) },
    ],
  ])('refuses %s', (_, part) => {
    expect(UpdateUnitRequest.safeParse({ ...content, ...part }).success).toBe(false);
  });

  it('needs a kind to add a unit', () => {
    expect(AddUnitRequest.safeParse({ ...content, expectedRevision: 1 }).success).toBe(false);
  });
});

describe('structure requests', () => {
  it('takes a place, an order and a page target', () => {
    expect(MoveUnitRequest.safeParse({ expectedRevision: 1, position: 0 }).success).toBe(true);
    expect(MoveUnitRequest.safeParse({ expectedRevision: 1, position: -1 }).success).toBe(false);
    const sectionIds = [randomUUID()];
    expect(SectionOrderRequest.safeParse({ expectedRevision: 1, sectionIds }).success).toBe(true);
    expect(PageTargetRequest.safeParse({ expectedRevision: 1, pageTarget: 2 }).success).toBe(true);
    expect(PageTargetRequest.safeParse({ expectedRevision: 1, pageTarget: 3 }).success).toBe(false);
    expect(AcceptSuggestionRequest.safeParse({ expectedRevision: 1 }).success).toBe(true);
    expect(AcceptSuggestionRequest.safeParse({}).success).toBe(false);
    expect(DraftRevisionRequest.safeParse({ expectedRevision: 1 }).success).toBe(true);
    expect(DraftRevisionRequest.safeParse({}).success).toBe(false);
  });
});
