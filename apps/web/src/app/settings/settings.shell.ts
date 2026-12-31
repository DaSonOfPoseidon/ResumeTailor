import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

// The settings pages, under the links between them
@Component({
  selector: 'app-settings-shell',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <nav aria-label="Settings">
      <a routerLink="/settings/providers" routerLinkActive="active" ariaCurrentWhenActive="page"
        >Providers</a
      >
      <a routerLink="/settings/models" routerLinkActive="active" ariaCurrentWhenActive="page"
        >Models</a
      >
      <a routerLink="/settings/tasks" routerLinkActive="active" ariaCurrentWhenActive="page"
        >Tasks</a
      >
      <a routerLink="/backups" routerLinkActive="active" ariaCurrentWhenActive="page">Backups</a>
    </nav>
    <router-outlet />
  `,
  styles: `
    nav {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2) 1.5rem;
      margin-bottom: var(--space-4);
      border-bottom: 1px solid var(--line);
    }
    a {
      padding: 0 0 var(--space-2);
      color: var(--quiet);
      font-weight: 600;
      text-decoration: none;
    }
    a:hover {
      color: var(--ink);
    }
    .active {
      color: var(--ink);
      box-shadow: 0 2px 0 var(--action);
    }
    // forced colors replace the colour and drop the shadow
    @media (forced-colors: active) {
      .active {
        text-decoration: underline 2px;
        text-underline-offset: 0.35em;
      }
    }
  `,
})
export class SettingsShell {}
