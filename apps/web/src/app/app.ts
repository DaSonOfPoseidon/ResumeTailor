import { Component, computed, inject } from '@angular/core';
import { isActive, Router, RouterLink, RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  private readonly router = inject(Router);

  protected readonly sections = [
    this.section('Applications', '/applications'),
    this.section('Your record', '/facts', '/import'),
    this.section('Settings', '/settings/providers', '/settings', '/backups'),
  ];

  // A part of the app, with the other pages that belong to it. Its link says `page` only where it
  // leads to the page that is shown.
  private section(name: string, link: string, ...others: string[]) {
    const here = [link, ...others].map((url) => isActive(url, this.router));
    const onLink = isActive(link, this.router, { paths: 'exact' });
    return {
      name,
      link,
      current: computed(() => {
        if (onLink()) {
          return 'page';
        }
        return here.some((active) => active()) ? 'true' : null;
      }),
    };
  }
}
