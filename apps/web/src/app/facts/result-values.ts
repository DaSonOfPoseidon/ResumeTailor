import { Metric } from '@resumetailor/shared';

// A result while it is edited, and what is wrong with it in the words of its form

export type ResultKey =
  | 'direction'
  | 'subject'
  | 'by'
  | 'from'
  | 'to'
  | 'unit'
  | 'lead'
  | 'value'
  | 'atLeast'
  | 'what'
  | 'period';
// every field of every kind, as the user typed it. The id stays, and so does what was typed for another kind.
export type ResultValues = Record<ResultKey, string> & { id: string; type: Metric['type'] };

export type ResultField = { key: ResultKey; label: string; example?: string; wide?: boolean };

const SUBJECT: ResultField = { key: 'subject', label: 'What was measured', wide: true };
const UNIT: ResultField = { key: 'unit', label: 'Unit', example: '%, USD or ms' };
const SPAN: ResultField = { key: 'period', label: 'Time span', example: 'in 6 months' };
export const RESULT_FIELDS: Record<Metric['type'], ResultField[]> = {
  change: [
    { key: 'direction', label: 'Direction' },
    SUBJECT,
    { key: 'by', label: 'By' },
    UNIT,
    SPAN,
  ],
  from_to: [SUBJECT, { key: 'from', label: 'From' }, { key: 'to', label: 'To' }, UNIT, SPAN],
  count: [
    { key: 'lead', label: 'Words before the number', example: 'serving' },
    { key: 'value', label: 'Number' },
    { key: 'atLeast', label: 'or more' },
    UNIT,
    { key: 'what', label: 'What was counted', example: 'users', wide: true },
    SPAN,
  ],
};

const EMPTY: Record<ResultKey, string> = {
  direction: '',
  subject: '',
  by: '',
  from: '',
  to: '',
  unit: '',
  lead: '',
  value: '',
  atLeast: '',
  what: '',
  period: '',
};

export const orNull = (text: string) => (text.trim() === '' ? null : text.trim());

// The form of a result, or of what was read of one: a field that has no value stays empty
export const valuesOf = (result: object): ResultValues => {
  const typed = Object.entries(result).map(([key, value]) => [key, String(value ?? '')]);
  return { ...EMPTY, ...Object.fromEntries(typed) } as ResultValues;
};

// nothing of it is filled in, and no direction is chosen
export const blankResult = (): ResultValues => ({
  ...EMPTY,
  id: crypto.randomUUID(),
  type: 'change',
});

// Number('') is 0, so a blank field is checked for first
const numberOf = (text: string) => (text.trim() === '' ? NaN : Number(text));

// The result as it would be saved, or why it can't be
const check = (values: ResultValues) =>
  Metric.safeParse({
    ...values,
    by: numberOf(values.by),
    from: numberOf(values.from),
    to: numberOf(values.to),
    value: numberOf(values.value),
    atLeast: values.atLeast === 'true',
    unit: orNull(values.unit),
    period: orNull(values.period),
  });

export const validOf = (results: ResultValues[]) =>
  results.flatMap((values) => {
    const { success, data } = check(values);
    return success ? [data] : [];
  });

// The first thing that is wrong with a result
export function problemOf(values: ResultValues): { label: string; why: string } | null {
  const [issue] = check(values).error?.issues ?? [];
  if (issue === undefined) {
    return null;
  }
  const key = String(issue.path[0]);
  const label = RESULT_FIELDS[values.type].find((field) => field.key === key)?.label ?? key;
  const why =
    key === 'direction'
      ? 'choose “went up” or “went down”'
      : issue.code === 'invalid_type'
        ? 'enter a number, such as 1200 or 2.5'
        : issue.message;
  return { label, why };
}
