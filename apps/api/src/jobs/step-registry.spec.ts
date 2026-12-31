import { WorkflowRegistry } from './step-registry.js';

const step = (name: string) => ({ name, handler: () => Promise.resolve(null) });

describe('the step of a run', () => {
  const registry = new WorkflowRegistry();
  registry.register('analyze', [step('read'), step('sort'), step('compare'), step('score')]);

  it('is found where it stands', () => {
    expect(registry.step('analyze', 1, 'sort')?.definition.name).toBe('sort');
  });

  // a run keeps the steps that it was started with
  it('is found by its name where a step was added before it since the run started', () => {
    expect(registry.step('analyze', 1, 'compare')?.definition.name).toBe('compare');
    expect(registry.step('analyze', 2, 'score')?.definition.name).toBe('score');
  });

  it('is not found once it is gone', () => {
    expect(registry.step('analyze', 1, 'judge')).toBeUndefined();
  });
});
