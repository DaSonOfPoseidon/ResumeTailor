import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { DraftStatusResponse } from '@resumetailor/shared';
import { ResumeLink } from './tailor-start';

async function open(status: DraftStatusResponse) {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  const http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(ResumeLink);
  fixture.componentRef.setInput('applicationId', 'a1');
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  fixture.detectChanges();
  http.expectOne('/api/applications/a1/draft-status').flush(status);
  await settle();
  const answerModels = async (locality: string) => {
    for (const request of http.match((r) => r.url.startsWith('/api/settings/'))) {
      const name = request.request.url.split('/').at(-1);
      request.flush(
        name === 'tasks'
          ? ['tailor_entry', 'truth_check'].map((taskName) => ({
              taskName,
              modelConfigId: 'm1',
              fallbackModelConfigIds: [],
            }))
          : name === 'models'
            ? [{ id: 'm1', providerId: 'p1', providerName: 'Cloud', label: 'B', status: 'active' }]
            : [{ id: 'p1', locality }],
      );
    }
    await settle();
  };
  return { http, fixture, settle, answerModels, root: fixture.nativeElement as HTMLElement };
}

const NONE = { draftId: null, tailor: null, verify: null };

describe('ResumeLink', () => {
  it('opens the resume that there is, or that is being written', async () => {
    const { root } = await open({ ...NONE, draftId: 'd1' });
    expect(root.querySelector('a')!.getAttribute('href')).toBe('/applications/a1/draft');

    TestBed.resetTestingModule();
    const running = await open({ ...NONE, tailor: { id: 't1', status: 'awaiting_user' } });
    expect(running.root.querySelector('a')!.getAttribute('href')).toBe('/applications/a1/draft');
    expect(running.root.querySelector('[data-test="tailor"]')).toBeNull();
  });

  it('says where the data goes, then starts tailoring and goes to the resume', async () => {
    const { http, settle, answerModels, root } = await open({
      ...NONE,
      tailor: { id: 't0', status: 'failed' },
    });
    const button = () => root.querySelector<HTMLButtonElement>('[data-test="tailor"]')!;
    expect(button().disabled).toBe(true);
    await answerModels('external');
    expect(root.textContent).toContain('your approved facts are sent to B (Cloud)');
    expect(root.textContent).toContain('the facts it cites are sent to B (Cloud)');
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    button().click();
    http.expectOne('/api/applications/a1/tailor').flush({ runId: 't1' });
    await settle();

    expect(go).toHaveBeenCalledWith(['/applications', 'a1', 'draft']);
  });
});
