import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { FactPayload } from '@resumetailor/shared';
import { DraftStore } from './draft-store';
import { draft, fact, facts } from './testing';

const setUp = () => {
  TestBed.configureTestingModule({
    providers: [DraftStore, provideHttpClient(), provideHttpClientTesting()],
  });
  const store = TestBed.inject(DraftStore);
  store.applicationId = 'a1';
  return { http: TestBed.inject(HttpTestingController), store };
};

describe('DraftStore', () => {
  it('drops what an earlier load brings once a later one has begun', async () => {
    const { http, store } = setUp();
    const status = (id: string) => ({
      draftId: null,
      tailor: null,
      verify: { id, status: 'failed' },
    });

    const older = store.load();
    const later = store.load();
    const [first, second] = http.match('/api/applications/a1/draft-status');
    const [firstFacts, secondFacts] = http.match('/api/facts');
    second!.flush(status('v2'));
    secondFacts!.flush(facts());
    await later;
    first!.flush(status('v1'));
    firstFacts!.flush({ containers: [], facts: [] });
    await older;

    expect(store.verifyRun()?.id).toBe('v2');
    expect(store.facts()?.facts.length).toBeGreaterThan(0);
  });

  it.each([500, 409])(
    'keeps nothing of a text that is discarded while its save is answered with %i',
    async (code) => {
      vi.useFakeTimers();
      const { http, store } = setUp();
      store.draft.set(draft());
      store.type('u1', 1, 'Given up');
      const saving = store.save('u1');
      await vi.advanceTimersByTimeAsync(0);
      const request = http.expectOne('/api/drafts/d1/units/u1');

      store.discard();
      request.flush({ message: 'no' }, { status: code, statusText: 'x' });
      await vi.advanceTimersByTimeAsync(0);
      // a conflict reads the draft again
      for (const read of http.match('/api/applications/a1/draft')) {
        read.flush(draft());
      }
      await saving;

      expect(store.typed().size).toBe(0);
    },
  );

  it('takes a fact as in use when the API does, by the same reading of its dates', () => {
    const { store } = setUp();
    const study = (start: string | null, end: string | null): FactPayload => ({
      kind: 'education',
      schemaVersion: 1,
      institution: 'Example University',
      credential: 'BSc',
      field: null,
      period: { start, end },
    });
    const job: FactPayload = {
      kind: 'employment',
      schemaVersion: 1,
      employer: 'Example Works',
      title: null,
      location: null,
      period: { start: '2099-05', end: null },
    };
    const certificate: FactPayload = {
      kind: 'certification',
      schemaVersion: 1,
      name: 'Example Certificate',
      issuer: null,
      issued: '2099-05',
      expires: null,
    };

    store.facts.set({
      containers: [],
      facts: [
        // a single date is the graduation, though it is stored as the start
        fact('expected', study('2099-05', null)),
        fact('later', study('2098-09', '2099-05')),
        fact('job', job),
        fact('certificate', certificate),
      ],
    });

    expect([...store.inUse().keys()]).toEqual(['expected-r']);
  });

  afterEach(() => vi.useRealTimers());
});
