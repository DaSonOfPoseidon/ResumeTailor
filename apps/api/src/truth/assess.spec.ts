import type { Claim } from '@resumetailor/shared';
import { accountFor } from './assess.js';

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
