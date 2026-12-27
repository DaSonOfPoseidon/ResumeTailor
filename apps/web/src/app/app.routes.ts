import { Routes } from '@angular/router';
import { AnalysisPage } from './applications/analysis.page';
import { ApplicationsPage } from './applications/applications.page';
import { NewApplicationPage } from './applications/new.page';
import { BackupsPage } from './backups/backups.page';
import { EditorPage, leaveGuard } from './drafts/editor.page';
import { FactsPage } from './facts/facts.page';
import { ImportPage } from './facts/import.page';
import { ModelsPage } from './settings/models.page';
import { ProvidersPage } from './settings/providers.page';
import { TasksPage } from './settings/tasks.page';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'facts' },
  { path: 'facts', title: 'Your record', component: FactsPage },
  // loaded when it is opened, as the first load is near its budget
  {
    path: 'facts/gaps',
    title: 'Fill the gaps',
    loadComponent: () => import('./facts/gaps.page').then((m) => m.GapsPage),
  },
  {
    path: 'facts/doubles',
    title: 'Doubles',
    loadComponent: () => import('./facts/doubles.page').then((m) => m.DoublesPage),
  },
  { path: 'import', title: 'Import a resume', component: ImportPage },
  { path: 'applications', title: 'Applications', component: ApplicationsPage },
  { path: 'applications/new', title: 'Add a posting', component: NewApplicationPage },
  { path: 'applications/:id', title: 'Application', component: AnalysisPage },
  {
    path: 'applications/:id/draft',
    title: 'Resume',
    component: EditorPage,
    canDeactivate: [leaveGuard],
  },
  { path: 'settings/providers', title: 'Providers', component: ProvidersPage },
  { path: 'settings/models', title: 'Models', component: ModelsPage },
  { path: 'settings/tasks', title: 'Tasks', component: TasksPage },
  { path: 'backups', title: 'Backups', component: BackupsPage },
];
