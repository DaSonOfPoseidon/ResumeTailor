import type { Db } from '../db/client.js';

export type StepContext = {
  runId: string;
  stepId: string;
  stepIdx: number;
  signal: AbortSignal;
  // outputs of the steps already done, by step name
  previous: Record<string, unknown>;
  // the external models the user approved for this step
  approvedExternalModelConfigIds: string[];
  db: Db;
};

// Returns the step's output, which is saved as JSON
export type StepHandler = (ctx: StepContext) => Promise<unknown>;

export type StepDefinition = { name: string; handler: StepHandler };

const workflows = new Map<string, readonly StepDefinition[]>();

export function registerWorkflow(kind: string, steps: StepDefinition[]): void {
  if (workflows.has(kind)) {
    throw new Error(`Workflow "${kind}" is already registered`);
  }
  if (steps.length === 0) {
    throw new Error(`Workflow "${kind}" needs at least one step`);
  }
  workflows.set(kind, steps);
}

export function getWorkflow(kind: string): readonly StepDefinition[] {
  const steps = workflows.get(kind);
  if (!steps) {
    throw new Error(`Workflow "${kind}" is not registered`);
  }
  return steps;
}
