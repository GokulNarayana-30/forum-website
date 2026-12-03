import { InjectionToken } from '@angular/core';
import { WebsiteError } from './api';
import { Category, Config, Detail, Item } from './models';

// The catalogue the server render uses at build time (audit I4). Prerendering builds one page per
// test and every page bootstraps a fresh app, so reading the catalogue the browser way would call
// the API hundreds of times in a burst and hit its 120 requests/minute limit. This reader keeps
// one list per render worker and paces every request.
// It stays importable by browser code and specs: no node: imports and no process access here.

const PREFIX = '[forum-website prerender]';
const STOPS =
  'The build stops so a site without test pages (or with the wrong ones) is never published.';

export interface ServerCatalog {
  items(): Promise<Item[]>;
  categories(): Promise<Category[]>;
  detail(id: string): Promise<Detail>;
  /** Resolves once the item list and categories have been read and checked. */
  ready(): Promise<void>;
}

export const SERVER_CATALOG = new InjectionToken<ServerCatalog>('SERVER_CATALOG');

/**
 * Whether a catalogue id is safe as a URL path segment and a file name
 * (tests/<id>/index.html, tests/<id>.html). 'index' would overwrite the tests listing page.
 */
export function isSafeItemId(id: string): boolean {
  return (
    typeof id === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) &&
    id.toLowerCase() !== 'index'
  );
}

/**
 * The gap between two catalogue requests of one prerender worker, so that all workers together,
 * counting each worker's first unpaced request, stay at or below 100 requests a minute. That
 * leaves room under the API's 120 for route extraction.
 */
export function prerenderIntervalMs(workers: number): number {
  const w = Number.isFinite(workers) ? Math.max(1, Math.floor(workers)) : 1;
  if (w > 16)
    throw new Error(
      `${PREFIX} ${w} prerender workers are too many for the catalogue API's 120 requests per minute; build with NG_BUILD_MAX_WORKERS=8`,
    );
  return Math.ceil((60000 * w) / (100 - w));
}

export interface ServerCatalogOptions {
  config: Pick<Config, 'mode' | 'apiBaseUrl'>;
  /** Minimum time between two request starts; 0 turns pacing off. */
  intervalMs: number;
  /** Keep the item list and categories for the life of this instance. */
  memo: boolean;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
}

function validItem(i: unknown): i is Item {
  if (!i || typeof i !== 'object') return false;
  const v = i as Record<string, unknown>;
  return (
    typeof v['id'] === 'string' &&
    typeof v['name'] === 'string' &&
    Number.isInteger(v['mrp_paise']) &&
    Array.isArray(v['category_ids'])
  );
}

export function createServerCatalog(options: ServerCatalogOptions): ServerCatalog {
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((message: string) => console.error(message));
  const interval = Math.max(0, options.intervalMs || 0);
  let nextSlot = Number.NEGATIVE_INFINITY;
  let itemsMemo: Promise<Item[]> | null = null;
  let categoriesMemo: Promise<Category[]> | null = null;

  const fail = (message: string): Error => {
    const error = new Error(`${PREFIX} ${message}`);
    log(error.message);
    return error;
  };

  const base = (): string => {
    if (options.config.mode !== 'live')
      throw fail(
        `public-config.ts is not in live mode (mode '${options.config.mode}'). The published site must be built from the live catalogue, never the preview one.`,
      );
    let url: URL;
    try {
      url = new URL(options.config.apiBaseUrl);
    } catch {
      throw fail(`the API base URL in public-config.ts is not a URL. ${STOPS}`);
    }
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
    )
      throw fail(`the API base URL must use https. ${STOPS}`);
    if (url.username || url.password || url.search || url.hash)
      throw fail(`the API base URL must not carry credentials, a query or a hash. ${STOPS}`);
    return options.config.apiBaseUrl.replace(/\/$/, '');
  };

  async function pace(): Promise<void> {
    if (interval <= 0) return;
    const current = now();
    const start = Math.max(current, nextSlot);
    nextSlot = start + interval;
    if (start > current) await sleep(start - current);
  }

  async function get<T>(path: string, missing?: () => Error): Promise<T> {
    const root = base();
    await pace();
    let response: Response;
    try {
      response = await fetchFn(root + path, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      throw fail(
        `GET ${path} failed (network: ${error instanceof Error ? error.message : String(error)}). ${STOPS}`,
      );
    }
    if (response.status === 404 && missing) throw missing();
    if (response.status === 429)
      throw fail(
        `GET ${path} answered HTTP 429 (rate limited). The API now blocks this address for a minute: wait a minute and build again, or build with NG_BUILD_MAX_WORKERS=2. ${STOPS}`,
      );
    if (!response.ok) throw fail(`GET ${path} answered HTTP ${response.status}. ${STOPS}`);
    try {
      return (await response.json()) as T;
    } catch {
      throw fail(
        `GET ${path} answered HTTP ${response.status} with a body that is not JSON. ${STOPS}`,
      );
    }
  }

  async function readItems(): Promise<Item[]> {
    const items = await get<unknown>('/catalog/items');
    if (!Array.isArray(items) || !items.every(validItem))
      throw fail(`GET /catalog/items answered HTTP 200 with an invalid item list. ${STOPS}`);
    if (items.length === 0)
      throw fail(`GET /catalog/items answered HTTP 200 with an empty item list. ${STOPS}`);
    const seen = new Set<string>();
    for (const item of items) {
      if (!isSafeItemId(item.id))
        throw fail(
          `GET /catalog/items answered HTTP 200 with an id that cannot be a page address: ${JSON.stringify(item.id)}. ${STOPS}`,
        );
      if (seen.has(item.id))
        throw fail(
          `GET /catalog/items answered HTTP 200 with a duplicate id: ${JSON.stringify(item.id)}. ${STOPS}`,
        );
      seen.add(item.id);
    }
    return items;
  }

  async function readCategories(): Promise<Category[]> {
    const categories = await get<unknown>('/catalog/categories');
    if (!Array.isArray(categories))
      throw fail(
        `GET /catalog/categories answered HTTP 200 with something other than a list. ${STOPS}`,
      );
    return categories as Category[];
  }

  const items = (): Promise<Item[]> => {
    if (!options.memo) return readItems();
    return (itemsMemo ??= readItems());
  };
  const categories = (): Promise<Category[]> => {
    if (!options.memo) return readCategories();
    return (categoriesMemo ??= readCategories());
  };

  return {
    items,
    categories,
    async detail(id: string): Promise<Detail> {
      const path = '/catalog/items/' + encodeURIComponent(id);
      const detail = await get<Detail>(
        path,
        () => new WebsiteError('not_found', 'This test could not be found.'),
      );
      if (
        !detail ||
        typeof detail !== 'object' ||
        !detail.item ||
        detail.item.id !== id ||
        typeof detail.item.name !== 'string'
      )
        throw fail(`GET ${path} answered HTTP 200 with a detail for another or no item. ${STOPS}`);
      return detail;
    },
    async ready(): Promise<void> {
      await Promise.all([items(), categories()]);
    },
  };
}
