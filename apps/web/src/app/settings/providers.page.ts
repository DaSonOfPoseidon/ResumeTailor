import { errorText } from '../shared/error-text';
import { Component, inject, signal } from '@angular/core';
import { SettingsApi, type Locality, type Provider, type ProviderKind } from './settings-api';

@Component({
  selector: 'app-providers-page',
  template: `
    <h1>Providers</h1>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }

    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Kind</th>
            <th>Locality</th>
            <th>Base URL</th>
            <th>API key variable</th>
          </tr>
        </thead>
        <tbody>
          @for (p of providers(); track p.id) {
            <tr>
              <td>{{ p.name }}</td>
              <td>{{ p.kind }}</td>
              <td>{{ p.locality }}</td>
              <td>{{ p.baseUrl }}</td>
              <td>
                @if (p.apiKeyEnv) {
                  {{ p.apiKeyEnv }} ({{ p.apiKeyPresent ? 'set' : 'not set' }})
                } @else {
                  none
                }
              </td>
            </tr>
          } @empty {
            <tr>
              <td colspan="5">No providers yet.</td>
            </tr>
          }
        </tbody>
      </table>
    </div>

    <h2 class="ruled">Add a provider</h2>
    <form class="fields" (submit)="create($event)">
      <label> Name <input name="name" required /> </label>
      <label>
        Kind
        <select name="kind">
          @for (kind of kinds; track kind) {
            <option [value]="kind">{{ kind }}</option>
          }
        </select>
      </label>
      <label>
        Locality
        <select name="locality">
          <option value="local">local (this machine or network)</option>
          <option value="external">external</option>
        </select>
      </label>
      <label> Base URL <input name="baseUrl" placeholder="http://ollama:11434/api" /> </label>
      <p data-test="ollama-hint" class="note wide">
        For the Ollama that comes with the app, enter http://ollama:11434/api. For another Ollama
        server, its host URL is enough (the app adds /api itself). For an OpenAI-compatible server
        include its path, usually /v1. A local provider's host may not resolve to a public address.
      </p>
      <label class="wide">
        API key variable
        <input name="apiKeyEnv" placeholder="OPENAI_API_KEY or RT_PROVIDER_KEY_..." />
      </label>
      <p data-test="key-hint" class="note wide">
        Only the name of an environment variable is stored, never the key. Set the standard provider
        variables on the server in .env, and any other, whose name must start with RT_PROVIDER_KEY_,
        in providers.env. Then run docker compose up -d web there.
      </p>
      <div class="actions wide">
        <button type="submit" class="primary">Add provider</button>
      </div>
    </form>
  `,
})
export class ProvidersPage {
  private readonly api = inject(SettingsApi);

  protected readonly kinds: ProviderKind[] = [
    'anthropic',
    'openai',
    'google',
    'openrouter',
    'ollama',
    'openai_compatible',
  ];
  protected readonly providers = signal<Provider[]>([]);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.providers.set(await this.api.providers());
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  protected async create(event: Event): Promise<void> {
    event.preventDefault();
    const formElement = event.target as HTMLFormElement;
    const form = new FormData(formElement);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    this.error.set(null);
    try {
      await this.api.createProvider({
        name: text('name'),
        kind: text('kind') as ProviderKind,
        locality: text('locality') as Locality,
        baseUrl: text('baseUrl') || null,
        apiKeyEnv: text('apiKeyEnv') || null,
      });
      formElement.reset();
    } catch (error) {
      this.error.set(errorText(error));
      return;
    }
    await this.load();
  }
}
