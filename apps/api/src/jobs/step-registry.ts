import type { Db, Tx } from '../db/client.js';

export type StepContext = {
  runId: string;
  // what the run is about, as given to startRun
  subjectId: string | null;
  stepId: string;
  stepIdx: number;
  signal: AbortSignal;
  // outputs of the steps already done, by step name
  previous: Record<string, unknown>;
  // the external model revisions the user approved for this step
  approvedExternalRevisionIds: string[];
  // what the step last had an AwaitingUserError keep; null before it kept anything
  kept?: unknown;
  db: Db;
};

// Returns the step's output, which is saved as JSON
export type StepHandler = (ctx: StepContext) => Promise<unknown>;

export type StepDefinition = {
  name: string;
  handler: StepHandler;
  // Saves the rows that the step's output stands for. It runs in the transaction that marks the step done,
  // so a step that is run again can't save them twice. `output` is the output as it is stored.
  onDone?: (tx: Tx, output: unknown, ctx: StepContext) => Promise<void>;
};

export class WorkflowRegistry {
  private readonly workflows = new Map<string, readonly StepDefinition[]>();

  register(kind: string, steps: StepDefinition[]): void {
    if (this.workflows.has(kind)) {
      throw new Error(`Workflow "${kind}" is already registered`);
    }
    if (steps.length === 0) {
      throw new Error(`Workflow "${kind}" needs at least one step`);
    }
    this.workflows.set(kind, steps);
  }

  get(kind: string): readonly StepDefinition[] {
    const steps = this.workflows.get(kind);
    if (!steps) {
      throw new Error(`Workflow "${kind}" is not registered`);
    }
    return steps;
  }
}
