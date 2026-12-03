import { inject } from '@angular/core';
import { RenderMode, ServerRoute } from '@angular/ssr';
import { SERVER_CATALOG } from './core/server-catalog';

export const serverRoutes: ServerRoute[] = [
  { path: '', renderMode: RenderMode.Prerender },
  // The catalogue pages are prerendered from the live catalogue at build time, so a static host
  // answers them with 200 and search engines can index every test and package (audit I4).
  { path: 'tests', renderMode: RenderMode.Prerender },
  {
    path: 'tests/:id',
    renderMode: RenderMode.Prerender,
    async getPrerenderParams() {
      const catalog = inject(SERVER_CATALOG);
      const items = await catalog.items();
      // The same ids the client links use with ['/tests', item.id].
      return items.map((item) => ({ id: item.id }));
    },
  },
  // Static pages a static host (GitHub Pages) must answer with 200, not the 404.html shell:
  // Play Console checks the privacy policy and account-deletion links.
  { path: 'privacy', renderMode: RenderMode.Prerender },
  { path: 'terms', renderMode: RenderMode.Prerender },
  { path: 'help', renderMode: RenderMode.Prerender },
  { path: 'delete-account', renderMode: RenderMode.Prerender },
  // Private or per-visitor pages render only in the browser: never server-rendered or prerendered.
  { path: 'cart', renderMode: RenderMode.Client },
  { path: 'sign-in', renderMode: RenderMode.Client },
  { path: 'auth/callback', renderMode: RenderMode.Client },
  { path: 'checkout', renderMode: RenderMode.Client },
  { path: 'payment-status', renderMode: RenderMode.Client },
  { path: 'confirmation', renderMode: RenderMode.Client },
  { path: 'bookings', renderMode: RenderMode.Client },
  { path: 'reports', renderMode: RenderMode.Client },
  { path: 'account', renderMode: RenderMode.Client },
  { path: 'chat', renderMode: RenderMode.Client },
  { path: '**', renderMode: RenderMode.Server },
];
