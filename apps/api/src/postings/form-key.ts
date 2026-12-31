import type { Requirement } from '@resumetailor/shared';
import { tidy } from '../common/words.js';
import { comparable } from './requirements.js';

// The key under which an answer to a requirement of an application form is found again, made from its term.
// It only finds suggestions: an earlier answer with the same key is shown beside the posting's own words, and
// counts only once the user confirms it there. A posting may add a condition on another line, which the term
// does not say, so nothing may rest on two keys being equal.
//
// A topic is a thing that forms ask and that postings word in several ways. A term is of a topic if it is one
// of the topic's wordings as a whole, with nothing left over but the words listed here, which add no condition.
// Any other term is the same only as itself.
//
// There is no key where the term does not say all that is asked: it was cut, so another may go on differently,
// or a number of years stands beside it.

const STATE =
  '(?:(?:is|are|will be) )?(?:required|mandatory|necessary|a must|a requirement|' +
  'a (?:prerequisite|condition|requirement) (?:of|for) (?:(?:your|any) )?employment)';
const PLACE =
  '(?:for|of) (?:this )?(?:position|role|job)|for employment|' +
  '(?:prior to|before|upon) (?:hire|employment)|in this (?:position|role)';

// any of these words, in any order, before a wording
const any = (words: string) => `(?:(?:${words}) )*`;

// What may stand before a test or a check that the applicant goes through. A verb needs its "a" or "an":
// "complete background checks" is work that someone does, and no check of them.
const CHECK_LEAD =
  '(?:must )?(?:be )?' +
  '(?:(?:(?:able|ability|willing|willingness|agree) to )?(?:(?:successful|successfully) )?' +
  '(?:pass|complete|completion of|undergo|submit to|consent to) (?:a|an) |(?:(?:a|an|the) )?)' +
  '(?:(?:successful|successfully) )?(?:(?:pre-?employment|employment) )?';

function topic(name: string, lead: string, wordings: readonly string[], results = '') {
  const cores = wordings.map((wording) => wording.replaceAll('+', '\\+')).join('|');
  return { name, asked: new RegExp(`^${lead}(?:${cores})${results}(?: (?:${STATE}|${PLACE}))*$`) };
}

const TOPICS = [
  topic(
    'us_work_authorization',
    any('a|an|the|must|be|have|has|currently|legal|legally|lawfully|proof of'),
    [
      'us work authorization',
      'us employment authorization',
      'us work eligibility',
      'us employment eligibility',
      'work authorization in us',
      'work authorization for us',
      'employment authorization in us',
      'authorized to work in us',
      'authorization to work in us',
      'eligible to work in us',
      'eligibility to work in us',
      'right to work in us',
      'legally able to work in us',
    ],
  ),
  topic(
    'background_check',
    CHECK_LEAD,
    ['background check', 'background checks', 'background screen', 'background screening'],
    '(?: results)?',
  ),
  topic(
    'drug_test',
    CHECK_LEAD,
    ['drug test', 'drug tests', 'drug testing', 'drug screen', 'drug screens', 'drug screening'],
    '(?: results)?',
  ),
  topic(
    'drivers_license',
    any(
      'a|an|the|must|be|in|have|has|having|hold|holds|holding|possess|possesses|possession of|valid|' +
        'current|active',
    ),
    [
      'drivers license',
      'drivers licence',
      'driver license',
      'driver licence',
      'driving license',
      'driving licence',
    ],
  ),
  topic('age_18', any('a|an|the|must|be'), [
    '18+',
    '18+ years of age',
    '18+ years old',
    '18 or older',
    '18 or over',
    '18 and older',
    '18 and over',
    '18 years or older',
    '18 years or over',
    '18 years and older',
    '18 years and over',
    '18 years of age',
    '18 years of age or older',
    '18 years of age or over',
    '18 years of age or above',
    '18 years of age and older',
    '18 years old',
    '18 years old or older',
    '18 years old or over',
    '18 years old and older',
    'at least 18',
    'at least 18 years of age',
    'at least 18 years old',
    'over 18',
    'over 18 years of age',
    'over 18 years old',
    'over the age of 18',
    'age 18',
    'age 18+',
    'age 18 or older',
    'age 18 or over',
    'age 18 and older',
    'age 18 and over',
    'aged 18 or older',
    'aged 18 or over',
    'aged 18 and over',
    'minimum age 18',
    'minimum age of 18',
  ]),
];

const US = /\bu\.s\.a\.|\bu\.s\.a\b|\bu\.s\.|\bu\.s\b|\busa\b|\bunited states(?: of america)?\b/g;

// A term is short (MAX_TERM_CHARS), which bounds what the patterns have to read
export function formKey({ term, minYears }: Pick<Requirement, 'term' | 'minYears'>): string | null {
  // before tidy, which writes "…" as full stops that are then dropped
  if (minYears !== null || term.endsWith('…')) {
    return null;
  }
  let text = comparable(tidy(term))
    .replace(/['ʼ]/g, '')
    .replace(US, 'us')
    .replace(/\bthe us\b/g, 'us')
    .replace(/\beighteen\b/g, '18');
  while (text.endsWith('.') || text.endsWith('!') || text.endsWith(';')) {
    text = text.slice(0, -1);
  }
  const found = TOPICS.find(({ asked }) => asked.test(text));
  return found?.name ?? `text:${comparable(term)}`;
}
