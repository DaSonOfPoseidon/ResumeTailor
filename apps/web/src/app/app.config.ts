import { provideHttpClient, withXsrfConfiguration } from '@angular/common/http';
import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter } from '@angular/router';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    // the API sets an XSRF-TOKEN cookie; HttpClient echoes it in X-XSRF-TOKEN on changes
    provideHttpClient(withXsrfConfiguration({})),
  ],
};
