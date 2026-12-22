import type { FactPayload, FactRevisionResponse, Metric, Period } from '@resumetailor/shared';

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
  const to = end === null ? 'end not stated' : end === 'present' ? 'present' : dateText(end);
  return `${start === null ? 'start not stated' : dateText(start)} to ${to}`;
}

export function metricText({ value, unit, direction, subject, period, scope }: Metric): string {
  const amount = unit === null ? `${value}` : unit === '%' ? `${value}%` : `${value} ${unit}`;
  const change = direction === 'absolute' ? '' : ` ${direction}`;
  const of = subject === null ? '' : direction === 'absolute' ? `, ${subject}` : ` in ${subject}`;
  return [`${amount}${change}${of}`, scope, period].filter(Boolean).join(', ');
}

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
      return {
        main: payload.text,
        details: [
          ...payload.metrics.map(metricText),
          ...(payload.skills.length > 0 ? [`Skills: ${payload.skills.join(', ')}`] : []),
          ...(payload.period === null ? [] : [periodText(payload.period)]),
        ],
      };
    case 'skill_claim':
      return { main: payload.skill, details: present(payload.detail) };
    case 'education':
      return {
        main: present(payload.credential, payload.institution).join(' at '),
        details: [...present(payload.field), periodText(payload.period)],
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
  }
}

export const STATUS_TEXT: Record<FactRevisionResponse['status'], string> = {
  approved: 'Approved',
  pending: 'Waiting',
  rejected: 'Rejected',
  superseded: 'Replaced',
};
