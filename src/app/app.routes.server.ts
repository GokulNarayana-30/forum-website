import { RenderMode, ServerRoute } from '@angular/ssr';
export const serverRoutes: ServerRoute[] = [
  { path: '', renderMode: RenderMode.Prerender },
  // Static pages a static host (GitHub Pages) must answer with 200, not the 404.html shell:
  // Play Console checks the privacy policy and account-deletion links.
  { path: 'privacy', renderMode: RenderMode.Prerender },
  { path: 'terms', renderMode: RenderMode.Prerender },
  { path: 'help', renderMode: RenderMode.Prerender },
  { path: 'delete-account', renderMode: RenderMode.Prerender },
  { path: 'payment-status', renderMode: RenderMode.Client },
  { path: '**', renderMode: RenderMode.Server },
];
