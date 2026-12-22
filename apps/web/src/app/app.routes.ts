import { Routes } from '@angular/router';
import { BackupsPage } from './backups/backups.page';
import { ModelsPage } from './settings/models.page';
import { ProvidersPage } from './settings/providers.page';
import { TasksPage } from './settings/tasks.page';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'settings/models' },
  { path: 'settings/providers', component: ProvidersPage },
  { path: 'settings/models', component: ModelsPage },
  { path: 'settings/tasks', component: TasksPage },
  { path: 'backups', component: BackupsPage },
];
