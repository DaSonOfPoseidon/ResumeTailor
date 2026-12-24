import type { Claim, ResumeDocument } from '@resumetailor/shared';
import type { ApprovedFact } from '../facts/facts.service.js';
import { accountFor, pendingChecks } from './assess.js';

const claim = (text: string): Claim => ({
  text,
  status: 'supported',
  factRevisionIds: [],
  unknownFact: false,
  explanation: '',
});
const left = (line: string, ...texts: string[]) =>
  accountFor(line, texts.map(claim))
    ?.slice(texts.length)
    .map(({ text, status }) => [text, status]);

describe('accountFor', () => {
  it('adds nothing when the claims hold the words of the line, joining words aside', () => {
    expect(left('Cut the load time by 30% for the team', 'Cut load time', '30%', 'team')).toEqual(
      [],
    );
    expect(left('Wrote C# and Node.js tools', 'WROTE c# tools', 'node.js')).toEqual([]);
  });

  it('flags every word that no claim holds, a negation too', () => {
    expect(left('Never failed to ship the release', 'ship the release')).toEqual([
      ['never failed', 'unsupported'],
    ]);
  });

  it('takes claims that share no word with the line as none', () => {
    expect(accountFor('Wrote a tool', [claim('The line is fine')])).toBeNull();
    // a joining word is not enough
    expect(accountFor('Wrote a tool', [claim('a line')])).toBeNull();
    expect(accountFor('Wrote a tool', [])).toBeNull();
  });

  it('tells words apart by their marks', () => {
    // two Hindi words that differ by one vowel sign
    expect(left('काम किया', 'काम', 'कया')).toEqual([['किया', 'unsupported']]);
  });

  it('takes an unspaced script letter by letter, so that claims can part it', () => {
    expect(left('ツールを書いた', 'ツールを', '書いた')).toEqual([]);
    expect(left('AWSで書いた', 'AWS', '書いた')).toEqual([['で', 'unsupported']]);
  });

  it('weighs the joining words of a line that holds nothing else', () => {
    expect(left('AS', 'AS')).toEqual([]);
    expect(accountFor('AS', [claim('Go')])).toBeNull();
  });
});

// a model does not know today's date, so the checker is told whether a degree is finished
describe('what the checker is given of a degree', () => {
  const plain = {
    kind: 'education',
    schemaVersion: 1,
    institution: 'Example College',
    credential: 'BSc',
    field: null,
  } as const;
  const school = {
    factId: 'school',
    revisionId: 'school-1',
    containerId: 'school',
    // a single date is the graduation, though it is stored as the start
    payload: { ...plain, period: { start: '2027-05', end: null } },
  } satisfies ApprovedFact;
  const unit = {
    id: 'u1',
    revision: 1,
    text: 'BSc in computing',
    supportingFactRevisionIds: ['school-1'],
  };
  const document = {
    sections: [{ entries: [{ id: 'school', units: [unit] }] }],
  } as unknown as ResumeDocument;
  const sent = (month: string) =>
    pendingChecks(document, [school], [], new Date(`${month}-15T00:00:00Z`))[0]!;

  it.each([
    ['2026-12', { degree: 'not finished yet', expected: '2027-05' }],
    ['2027-05', { degree: 'completed', graduated: '2027-05' }],
  ])('says in %s how far it is, and gives no period', (month, degree) => {
    expect(sent(month).input.facts).toStrictEqual([
      { ref: 'F1', payload: { ...plain, ...degree } },
    ]);
  });

  it('is read again once the degree is finished, and not before', () => {
    expect(sent('2027-04').inputSha256).toBe(sent('2026-12').inputSha256);
    expect(sent('2027-05').inputSha256).not.toBe(sent('2027-04').inputSha256);
  });
});
