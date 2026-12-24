import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ProvidersPage } from './providers.page';

describe('ProvidersPage', () => {
  it('says which file each kind of key variable goes in', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(ProvidersPage);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/settings/providers').flush([]);

    const hint = (fixture.nativeElement as HTMLElement).querySelector('[data-test="key-hint"]');

    expect(hint?.textContent).toMatch(/standard provider variables[^.]*in\s+\.env/);
    expect(hint?.textContent).toMatch(/RT_PROVIDER_KEY_[^.]*in\s+providers\.env/);
    // a restart keeps the old environment
    expect(hint?.textContent).toContain('docker compose up -d web');
    expect(hint?.textContent).not.toContain('restart');
  });

  // a model server on the host is another service's: the app has its own, under the name ollama
  it('points an Ollama provider at the Compose service', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(ProvidersPage);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/settings/providers').flush([]);
    const page = fixture.nativeElement as HTMLElement;

    expect(page.querySelector('[data-test="ollama-hint"]')?.textContent).toContain(
      'http://ollama:11434/api',
    );
    expect(page.querySelector<HTMLInputElement>('[name="baseUrl"]')?.placeholder).toBe(
      'http://ollama:11434/api',
    );
  });
});
