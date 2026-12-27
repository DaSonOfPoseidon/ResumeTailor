import * as z from 'zod';
import { FactPayload, Metric, missingParts } from './facts.js';
import type { RunResponse } from './uploads.js';
import { line } from './text.js';
import { uncoveredNumbers } from './wordings.js';

// What a fact can lack, and the user is then asked for
export const Gap = z.enum([
  'parts',
  'results',
  'skills',
  'employer',
  'title',
  'dates',
  'link',
  'institution',
  'credential',
  'issuer',
  'issued',
]);
export type Gap = z.infer<typeof Gap>;

const lacking = (...gaps: [Gap, boolean][]): Gap[] =>
  gaps.filter(([, lacks]) => lacks).map(([gap]) => gap);

// An achievement is never asked for dates: it has those of its job or project
export function gapsOf(payload: FactPayload): Gap[] {
  switch (payload.kind) {
    case 'accomplishment': {
      // a line that is only quoted is never worded anew, so it needs no parts and no results
      const free = payload.use === 'free';
      return lacking(
        ['parts', missingParts(payload).length > 0],
        ['results', free && (payload.metrics.length === 0 || uncoveredNumbers(payload).length > 0)],
        ['skills', payload.skills.length === 0],
      );
    }
    case 'employment':
      return lacking(
        ['employer', payload.employer === null],
        ['title', payload.title === null],
        ['dates', payload.period.start === null],
      );
    case 'project':
      return lacking(
        ['dates', payload.period.start === null && payload.period.end === null],
        ['link', payload.url === null],
      );
    case 'education':
      return lacking(
        ['institution', payload.institution === null],
        ['credential', payload.credential === null],
        ['dates', payload.period.start === null && payload.period.end === null],
      );
    case 'certification':
      return lacking(['issuer', payload.issuer === null], ['issued', payload.issued === null]);
    case 'skill_claim':
    case 'eligibility':
      return [];
  }
}

// A result as a model read it, to fill a form with: code can't place it. Its amounts and words stand in the line,
// and a word that doesn't is empty. Whether they belong together, and which way it went, is for the user to say,
// so it is no Metric, and can't be saved as one before the user has.
export const ResultDraft = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('change'),
    // the user chooses it: code can't confirm what a reply says of it
    direction: z.null(),
    subject: z.string().max(200),
    by: z.number(),
    unit: z.string().nullable(),
  }),
  z.object({
    type: z.literal('from_to'),
    subject: z.string().max(200),
    from: z.number(),
    to: z.number(),
    unit: z.string().nullable(),
  }),
  z.object({
    type: z.literal('count'),
    lead: z.string().max(60),
    value: z.number(),
    atLeast: z.boolean(),
    unit: z.string().nullable(),
    what: z.string().max(200),
  }),
]);
export type ResultDraft = z.infer<typeof ResultDraft>;

// What a model read out of an achievement's own line, after code checked it. It is no fact, and nothing rests
// on it.
export const FactSuggestion = z.object({
  // the results that code could place
  results: z.array(Metric),
  drafts: z.array(ResultDraft),
  // `sure` says that the dictionary or the record knows the skill
  skills: z.array(z.object({ name: line(100), sure: z.boolean() })),
});
export type FactSuggestion = z.infer<typeof FactSuggestion>;

export const FillFactRequest = z.object({
  // the newest revision when the user was shown the fact
  basedOnRevisionId: z.uuid(),
  payload: FactPayload,
  // what the user has nothing to add for
  dismiss: z.array(Gap),
});
export type FillFactRequest = z.infer<typeof FillFactRequest>;

export const DismissGapsRequest = z.object({ gaps: z.array(Gap) });
export type DismissGapsRequest = z.infer<typeof DismissGapsRequest>;

export type GapItem = {
  factId: string;
  // the newest revision, which a fill is based on; the payload may be the older one in use
  basedOnRevisionId: string;
  containerId: string | null;
  payload: FactPayload;
  gaps: Gap[];
  suggestion: FactSuggestion | null;
};
export type GapsResponse = {
  // the newest reading of the lines, if there was one
  run: Pick<RunResponse, 'id' | 'status'> | null;
  // in the order of the record
  items: GapItem[];
};
