import { PermanentTaskError } from '../llm/errors.js';

// An attempt asks nothing further after this long, so that it doesn't hold up the other work of the app
const READING_BUDGET_MS = 60 * 60_000;

// Asks a model about one thing of the record after the other, for a step of a run. Each answer is saved as it
// comes: a retry, a restart or the next run goes on with what is left.
export async function readEach<T>({
  signal,
  clock,
  unanswered,
  open,
  keyOf,
  read,
}: {
  signal: AbortSignal;
  clock: () => number;
  // What was asked about and got no answer. A later attempt asks it last, so that it can't keep the rest from
  // being read.
  unanswered: Set<string>;
  // what is left to ask about; read again before each call, as facts change while this runs
  open: () => Promise<T[]>;
  keyOf: (item: T) => string;
  // asks and saves; false when the model gave nothing of use
  read: (item: T) => Promise<boolean>;
}): Promise<void> {
  const began = clock();
  const asked = new Set<string>();
  // whether the model answered for anything in this attempt
  let answered = false;
  for (;;) {
    signal.throwIfAborted();
    const left = (await open()).filter((item) => !asked.has(keyOf(item)));
    const next = left.find((item) => !unanswered.has(keyOf(item))) ?? left[0];
    // what is unread stays open, and the next run goes on there
    if (!next || clock() - began >= READING_BUDGET_MS) {
      break;
    }
    asked.add(keyOf(next));
    let done = false;
    try {
      done = await read(next);
    } finally {
      // a call that was cancelled says nothing about what it asked
      if (!done && !signal.aborted) {
        unanswered.add(keyOf(next));
      }
    }
    answered ||= done;
  }
  // A run that got nothing says so, as a model that is set up wrongly answers for nothing. Another attempt of
  // the job wouldn't change that.
  if (asked.size > 0 && !answered) {
    throw new PermanentTaskError(
      'The model gave no usable answer for any line that it was asked about. If this happens again, check the model’s settings.',
    );
  }
}
