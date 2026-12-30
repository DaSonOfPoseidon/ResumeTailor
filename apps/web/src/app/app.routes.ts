import { Routes } from '@angular/router';
import { AnalysisPage } from './applications/analysis.page';
import { ApplicationsPage } from './applications/applications.page';
import { NewApplicationPage } from './applications/new.page';
import { EditorPage, leaveGuard } from './drafts/editor.page';
import { FactsPage } from './facts/facts.page';
import { ImportPage } from './facts/import.page';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'applications' },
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
  // the settings pages, under the links between them. They are seldom opened, so they load then.
  {
    path: '',
    loadComponent: () => import('./settings/settings.shell').then((m) => m.SettingsShell),
    children: [
      {
        path: 'settings/providers',
        title: 'Providers',
        loadComponent: () => import('./settings/providers.page').then((m) => m.ProvidersPage),
      },
      {
        path: 'settings/models',
        title: 'Models',
        loadComponent: () => import('./settings/models.page').then((m) => m.ModelsPage),
      },
      {
        path: 'settings/tasks',
        title: 'Tasks',
        loadComponent: () => import('./settings/tasks.page').then((m) => m.TasksPage),
      },
      {
        path: 'backups',
        title: 'Backups',
        loadComponent: () => import('./backups/backups.page').then((m) => m.BackupsPage),
      },
    ],
  },
];
