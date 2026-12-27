import type { FactPayload, FactResponse } from '@resumetailor/shared';
import { placeName } from './new-fact';

const line: FactPayload = {
  kind: 'accomplishment',
  schemaVersion: 1,
  text: 'Sorted mail',
  use: 'free',
  action: null,
  object: null,
  method: null,
  context: null,
  skills: [],
  period: null,
  metrics: [],
};

describe('placeName', () => {
  const job = (title: string | null, employer: string | null): FactPayload => ({
    kind: 'employment',
    schemaVersion: 1,
    title,
    employer,
    location: null,
    period: { start: null, end: null },
  });
  const fact = (
    containerId: string,
    payload: FactPayload,
    parts: Partial<FactResponse> = {},
  ): FactResponse => {
    const revision = { payload } as FactResponse['newest'];
    return {
      id: 'f',
      kind: payload.kind,
      containerId,
      status: 'active',
      current: revision,
      newest: revision,
      ...parts,
    };
  };
  const containers = [{ id: 'job', kind: 'job' as const, name: 'Northwind' }];
  const named = (...facts: FactResponse[]) => placeName({ containers, facts }, 'job');

  it('names a job as its own fact does, the version in use first', () => {
    const changed = { payload: job('Manager', 'Northwind') } as FactResponse['newest'];
    expect(named(fact('job', job('Dispatcher', 'Northwind'), { newest: changed }))).toBe(
      'Dispatcher at Northwind',
    );
    const waiting = { payload: job('Clerk', 'Northwind'), status: 'pending' };
    expect(
      named(
        fact('job', waiting.payload, { current: null, newest: waiting as FactResponse['newest'] }),
      ),
    ).toBe('Clerk at Northwind');
  });

  const rejected = fact('job', job('Wrong title', 'Northwind'), {
    current: null,
    newest: {
      payload: job('Wrong title', 'Northwind'),
      status: 'rejected',
    } as FactResponse['newest'],
  });

  it('passes over a rejected fact for the one that was added in its place', () => {
    expect(named(rejected, fact('job', job('Dispatcher', 'Northwind')))).toBe(
      'Dispatcher at Northwind',
    );
  });

  it.each([
    ['there is none', []],
    ['it is retired', [fact('job', job('Clerk', 'Northwind'), { status: 'retired' })]],
    ['it is rejected', [rejected]],
    ['it is of another job', [fact('other', job('Clerk', 'Northwind'))]],
    ['only a line stands there', [fact('job', line)]],
    ['it gives neither title nor employer', [fact('job', job(null, null))]],
  ])('falls back to the container’s name where %s', (_, facts) => {
    expect(named(...facts)).toBe('Northwind');
  });

  it('knows no name for what stands in no container', () => {
    expect(placeName({ containers, facts: [] }, null)).toBeUndefined();
  });
});
