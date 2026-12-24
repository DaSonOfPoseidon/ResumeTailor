import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DraftStore } from './draft-store';
import { facts } from './testing';

describe('DraftStore', () => {
  it('drops what an earlier load brings once a later one has begun', async () => {
    TestBed.configureTestingModule({
      providers: [DraftStore, provideHttpClient(), provideHttpClientTesting()],
    });
    const http = TestBed.inject(HttpTestingController);
    const store = TestBed.inject(DraftStore);
    store.applicationId = 'a1';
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
});
