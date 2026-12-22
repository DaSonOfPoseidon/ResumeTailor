import { Routes } from '@angular/router';
import { BackupsPage } from './backups/backups.page';
import { FactsPage } from './facts/facts.page';
import { ImportPage } from './facts/import.page';
import { ModelsPage } from './settings/models.page';
import { ProvidersPage } from './settings/providers.page';
import { TasksPage } from './settings/tasks.page';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'facts' },
  { path: 'facts', title: 'Your record', component: FactsPage },
  { path: 'import', title: 'Import a resume', component: ImportPage },
  { path: 'settings/providers', title: 'Providers', component: ProvidersPage },
  { path: 'settings/models', title: 'Models', component: ModelsPage },
  { path: 'settings/tasks', title: 'Tasks', component: TasksPage },
  { path: 'backups', title: 'Backups', component: BackupsPage },
];
