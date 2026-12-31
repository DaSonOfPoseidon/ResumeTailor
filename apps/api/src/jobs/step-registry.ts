import type { Db, Tx } from '../db/client.js';

export type StepContext = {
  runId: string;
  // what the run is about, as given to startRun
  subjectId: string | null;
  stepId: string;
  stepIdx: number;
  // which of the parts a repeated step is run for, and null in any other step
  part: string | null;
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
  // Run once for each part that the run is started with, as the steps "<name>:<part>", one after the other.
  // So every part has a step's time limit, retries and approvals to itself.
  repeated?: boolean;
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

  // The names of the steps of a run that is started with these parts
  stepNames(kind: string, parts: readonly string[]): string[] {
    return this.get(kind).flatMap(({ name, repeated }) =>
      repeated ? parts.map((part) => `${name}:${part}`) : [name],
    );
  }

  // The definition of the stored step `name` at `idx` of a run, and its part
  step(
    kind: string,
    idx: number,
    name: string,
  ): { definition: StepDefinition; part: string | null } | undefined {
    const steps = this.get(kind);
    // where a step repeats, the stored index says nothing about which definition it is. Elsewhere it does
    // not once a step was added: a run keeps the steps that it was started with, so theirs are found by name.
    const here = steps[idx];
    if (!steps.some(({ repeated }) => repeated) && here?.name === name) {
      return { definition: here, part: null };
    }
    for (const definition of steps) {
      if (!definition.repeated && definition.name === name) {
        return { definition, part: null };
      }
      if (definition.repeated && name.startsWith(`${definition.name}:`)) {
        return { definition, part: name.slice(definition.name.length + 1) };
      }
    }
    return undefined;
  }

  get(kind: string): readonly StepDefinition[] {
    const steps = this.workflows.get(kind);
    if (!steps) {
      throw new Error(`Workflow "${kind}" is not registered`);
    }
    return steps;
  }
}
