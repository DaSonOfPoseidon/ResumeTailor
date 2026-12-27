import {
  type FactPayload,
  type FactRevisionResponse,
  graduationOf,
  type Metric,
  type Period,
  wordingsOf,
} from '@resumetailor/shared';

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

// "2020-03" as "Mar 2020"; a year alone stays a year
export function dateText(date: string): string {
  const [year, month] = date.split('-');
  return month === undefined ? date : `${MONTHS[Number(month) - 1]} ${year}`;
}

export function periodText(period: Period | null): string {
  if (period === null || (period.start === null && period.end === null)) {
    return 'dates not stated';
  }
  const { start, end } = period;
  if (start === null && end === 'present') {
    return 'to present, start not stated';
  }
  const to = end === null ? 'end not stated' : end === 'present' ? 'present' : dateText(end);
  return `${start === null ? 'start not stated' : dateText(start)} to ${to}`;
}

// The dates of an education, whose single date is the graduation
export function studyText(period: Period): string {
  const graduation = graduationOf(period);
  return graduation === null ? periodText(period) : `Graduation ${dateText(graduation)}`;
}

// A result in words, with its time span when there is one: the last of its wordings, which for a range is
// without a verb. A change has none without, and the first verb stands for it.
export function metricText(metric: Metric): string {
  const all = wordingsOf(metric);
  // the second half of the wordings is the first again, with the time span
  const first = metric.period === null ? 0 : all.length / 2;
  return metric.type === 'change' ? all[first]! : all.at(-1)!;
}

type Accomplishment = Extract<FactPayload, { kind: 'accomplishment' }>;

const PART_NAMES = [
  ['action', 'What you did'],
  ['object', 'What it was'],
  ['method', 'How'],
  ['context', 'For whom or where'],
] as const;

const accomplishmentDetails = (payload: Accomplishment): string[] => [
  ...(payload.use === 'quote_only' ? ['Quote only'] : []),
  ...PART_NAMES.flatMap(([key, name]) =>
    payload[key] === null ? [] : [`${name}: ${payload[key]}`],
  ),
  ...payload.metrics.map((metric) => `Result: ${metricText(metric)}`),
  ...(payload.skills.length > 0 ? [`Skills: ${payload.skills.join(', ')}`] : []),
  ...(payload.period === null ? [] : [periodText(payload.period)]),
];

export const uncoveredNote = (number: string) =>
  `“${number}”: This number can't be used until you add it as a result.`;

export const TOPICS = {
  work_authorization: 'Work authorization',
  clearance: 'Clearance',
  location: 'Location',
  relocation: 'Relocation',
  travel: 'Travel',
};

export type FactText = { main: string; details: string[] };

// What a fact says: one line, and the details that are part of what gets approved
export function factText(payload: FactPayload): FactText {
  const present = (...parts: (string | null)[]) => parts.filter((part) => part !== null);
  switch (payload.kind) {
    case 'employment':
      return {
        main: present(payload.title, payload.employer).join(' at '),
        details: [periodText(payload.period), ...present(payload.location)],
      };
    case 'accomplishment':
      return { main: payload.text, details: accomplishmentDetails(payload) };
    case 'skill_claim':
      return { main: payload.skill, details: present(payload.detail) };
    case 'education':
      return {
        main: present(payload.credential, payload.institution).join(' at '),
        details: [...present(payload.field), studyText(payload.period)],
      };
    case 'certification':
      return {
        main: payload.name,
        details: [
          ...present(payload.issuer),
          ...(payload.issued === null ? [] : [`Issued ${dateText(payload.issued)}`]),
          ...(payload.expires === null ? [] : [`Expires ${dateText(payload.expires)}`]),
        ],
      };
    case 'eligibility':
      return { main: payload.statement, details: [TOPICS[payload.topic]] };
    case 'project':
      // the link is shown as text, never as something to click
      return { main: payload.name, details: [periodText(payload.period), ...present(payload.url)] };
  }
}

export const STATUS_TEXT: Record<FactRevisionResponse['status'], string> = {
  approved: 'Approved',
  pending: 'Waiting',
  rejected: 'Rejected',
  superseded: 'Replaced',
};
