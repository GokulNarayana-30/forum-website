import { availableParallelism } from 'node:os';
import {
  mergeApplicationConfig,
  ApplicationConfig,
  inject,
  isDevMode,
  provideAppInitializer,
} from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';
import { appConfig } from './app.config';
import { serverRoutes } from './app.routes.server';
import { publicConfig } from './core/public-config';
import { SERVER_CATALOG, createServerCatalog, prerenderIntervalMs } from './core/server-catalog';

// Angular renders prerendered pages in NG_BUILD_MAX_WORKERS worker threads, or one fewer than the
// machine's cores. Each worker loads this module once and paces its own catalogue requests.
function prerenderWorkers(): number {
  const configured = Number(process.env['NG_BUILD_MAX_WORKERS']);
  if (Number.isInteger(configured) && configured > 0) return configured;
  return Math.max(availableParallelism() - 1, 1);
}

// One instance per worker, kept across pages: every page bootstraps a new app injector, so it is
// provided with useValue (not a factory) to keep the item list read once (audit I4).
// `ng serve` (dev mode) reads fresh and unpaced.
const serverCatalog = createServerCatalog({
  config: publicConfig,
  intervalMs: isDevMode() ? 0 : prerenderIntervalMs(prerenderWorkers()),
  memo: !isDevMode(),
});

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(withRoutes(serverRoutes)),
    { provide: SERVER_CATALOG, useValue: serverCatalog },
    // A catalogue that cannot be read fails every server render, and so the build.
    provideAppInitializer(() => inject(SERVER_CATALOG).ready()),
  ],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
