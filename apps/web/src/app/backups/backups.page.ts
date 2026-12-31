import { Component, inject, signal } from '@angular/core';
import { errorText } from '../shared/error-text';
import { SettingsApi, type BackupStatus, type RunStatus } from '../settings/settings-api';

@Component({
  selector: 'app-backups-page',
  template: `
    <h1>Backups</h1>
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @if (status(); as s) {
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>Run</th>
              <th>When</th>
              <th>Result</th>
              <th>Failed at</th>
            </tr>
          </thead>
          <tbody>
            @for (row of rows(s); track row.name) {
              <tr>
                <td>{{ row.name }}</td>
                @if (row.run; as run) {
                  <td>{{ run.at }}</td>
                  <td>{{ run.status }}</td>
                  <td>{{ run.stage ?? '' }}</td>
                } @else {
                  <td colspan="3">never</td>
                }
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class BackupsPage {
  private readonly api = inject(SettingsApi);

  protected readonly status = signal<BackupStatus | null>(null);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  protected rows(s: BackupStatus): { name: string; run: RunStatus }[] {
    return [
      { name: 'Last backup', run: s.backup },
      { name: 'Last verify', run: s.verify },
      { name: 'Last restore drill', run: s.drill },
    ];
  }

  private async load(): Promise<void> {
    try {
      this.status.set(await this.api.backupStatus());
    } catch (error) {
      this.error.set(errorText(error));
    }
  }
}
