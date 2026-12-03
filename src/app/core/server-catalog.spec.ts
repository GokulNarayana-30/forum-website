import { describe, expect, it, vi } from 'vitest';
import { WebsiteError } from './api';
import { createServerCatalog, isSafeItemId, prerenderIntervalMs } from './server-catalog';

const BASE = 'https://api.example.invalid/v1/';
const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: 'Test ' + id,
  kind: 'test',
  category_ids: ['cat-a'],
  mrp_paise: 49900,
  ...extra,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(
  options: {
    mode?: 'live' | 'preview';
    memo?: boolean;
    intervalMs?: number;
    answers?: Record<string, () => Response | Promise<Response>>;
  } = {},
) {
  const answers = options.answers ?? {};
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).replace('https://api.example.invalid/v1', '');
    const answer = answers[path];
    if (!answer) return json({ code: 'not_found' }, 404);
    return answer();
  });
  const sleep = vi.fn(async (_ms: number) => undefined);
  const log = vi.fn();
  const catalog = createServerCatalog({
    config: { mode: options.mode ?? 'live', apiBaseUrl: BASE },
    intervalMs: options.intervalMs ?? 0,
    memo: options.memo ?? true,
    fetchFn: fetchFn as unknown as typeof fetch,
    sleep,
    now: () => 0,
    log,
  });
  return { catalog, fetchFn, sleep, log };
}

describe('prerenderIntervalMs', () => {
  it('paces every worker so the build stays under 100 requests a minute', () => {
    expect(prerenderIntervalMs(3)).toBe(1856);
    expect(prerenderIntervalMs(9)).toBe(5935);
    expect(prerenderIntervalMs(1)).toBe(607);
  });
  it('treats zero, NaN and negative counts as one worker', () => {
    expect(prerenderIntervalMs(0)).toBe(607);
    expect(prerenderIntervalMs(Number.NaN)).toBe(607);
    expect(prerenderIntervalMs(-4)).toBe(607);
  });
  it('refuses more than 16 workers and names NG_BUILD_MAX_WORKERS', () => {
    expect(() => prerenderIntervalMs(16)).not.toThrow();
    expect(() => prerenderIntervalMs(17)).toThrow(/NG_BUILD_MAX_WORKERS/);
  });
});

describe('isSafeItemId', () => {
  it.each(['p-basic-health-package', 'tst-hba1c', 't-24-hour-urinary-creatinine'])(
    'accepts %s',
    (id) => expect(isSafeItemId(id)).toBe(true),
  );
  it.each(['', '../x', 'a/b', 'a b', '-x', 'index', 'INDEX', 'a'.repeat(129)])('rejects %j', (id) =>
    expect(isSafeItemId(id)).toBe(false),
  );
  it('rejects non-strings', () => {
    expect(isSafeItemId(42 as unknown as string)).toBe(false);
  });
});

describe('createServerCatalog', () => {
  it('refuses the preview catalogue and never calls fetch', async () => {
    const { catalog, fetchFn } = setup({ mode: 'preview' });
    for (const call of [
      () => catalog.items(),
      () => catalog.categories(),
      () => catalog.detail('tst-hba1c'),
      () => catalog.ready(),
    ]) {
      await expect(call()).rejects.toThrow(/^\[forum-website prerender\].*live mode/);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses a plain http API outside localhost', async () => {
    const fetchFn = vi.fn();
    const catalog = createServerCatalog({
      config: { mode: 'live', apiBaseUrl: 'http://api.example.invalid/v1' },
      intervalMs: 0,
      memo: true,
      fetchFn: fetchFn as unknown as typeof fetch,
      log: () => undefined,
    });
    await expect(catalog.items()).rejects.toThrow(/\[forum-website prerender\]/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('reads the public item list without credentials or an Authorization header', async () => {
    const { catalog, fetchFn } = setup({
      answers: { '/catalog/items': () => json([item('tst-hba1c'), item('p-basic')]) },
    });
    const items = await catalog.items();
    expect(items.map((i) => i.id)).toEqual(['tst-hba1c', 'p-basic']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.example.invalid/v1/catalog/items');
    expect(init.credentials).toBe('omit');
    const headers = new Headers(init.headers);
    expect(headers.has('Authorization')).toBe(false);
    expect(headers.get('Accept')).toBe('application/json');
  });

  it.each([
    ['an empty list', []],
    ['an item without a name', [{ ...item('a'), name: undefined }]],
    ['an item without an id', [{ ...item('a'), id: undefined }]],
    ['a non-integer price', [item('a', { mrp_paise: 10.5 })]],
    ['an item without category_ids', [item('a', { category_ids: 'x' })]],
    ['a non-array answer', { items: [] }],
  ])('rejects %s', async (_label, body) => {
    const { catalog } = setup({ answers: { '/catalog/items': () => json(body) } });
    await expect(catalog.items()).rejects.toThrow(/\[forum-website prerender\]/);
  });

  it('rejects an unsafe id and names it', async () => {
    const { catalog } = setup({
      answers: { '/catalog/items': () => json([item('ok'), item('../evil')]) },
    });
    await expect(catalog.items()).rejects.toThrow(/\.\.\/evil/);
  });

  it('rejects a duplicate id', async () => {
    const { catalog } = setup({
      answers: { '/catalog/items': () => json([item('dup'), item('dup')]) },
    });
    await expect(catalog.items()).rejects.toThrow(/dup/);
  });

  it('memoizes the list when memo is on', async () => {
    const { catalog, fetchFn } = setup({
      memo: true,
      answers: { '/catalog/items': () => json([item('a')]) },
    });
    await catalog.items();
    await catalog.items();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('reads again when memo is off', async () => {
    const { catalog, fetchFn } = setup({
      memo: false,
      answers: { '/catalog/items': () => json([item('a')]) },
    });
    await catalog.items();
    await catalog.items();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('maps a detail 404 to the not_found WebsiteError without logging it', async () => {
    const { catalog, log } = setup();
    const error = await catalog.detail('missing').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WebsiteError);
    expect((error as WebsiteError).code).toBe('not_found');
    expect(log).not.toHaveBeenCalled();
  });

  it('fails fast on 429 and tells the builder how to recover', async () => {
    const { catalog, fetchFn, log } = setup({
      answers: { '/catalog/items/tst-a': () => json({ message: 'slow down' }, 429) },
    });
    await expect(catalog.detail('tst-a')).rejects.toThrow(/429[\s\S]*NG_BUILD_MAX_WORKERS/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('names the status and path of any other error answer and logs it', async () => {
    const { catalog, log } = setup({
      answers: { '/catalog/items/tst-a': () => json({}, 503) },
    });
    await expect(catalog.detail('tst-a')).rejects.toThrow(/HTTP 503/);
    await expect(catalog.detail('tst-a')).rejects.toThrow(/GET \/catalog\/items\/tst-a/);
    expect(String(log.mock.calls[0]?.[0])).toContain('/catalog/items/tst-a');
  });

  it('names the path of a network failure', async () => {
    const { catalog } = setup({
      answers: {
        '/catalog/items/tst-a': () => {
          throw new TypeError('fetch failed');
        },
      },
    });
    await expect(catalog.detail('tst-a')).rejects.toThrow(/\/catalog\/items\/tst-a/);
  });

  it('rejects a detail answer for another item', async () => {
    const { catalog } = setup({
      answers: {
        '/catalog/items/tst-a': () =>
          json({ item: item('tst-b'), description: null, preparation: [], parameters: [] }),
      },
    });
    await expect(catalog.detail('tst-a')).rejects.toThrow(/\[forum-website prerender\]/);
  });

  it('resolves a valid detail', async () => {
    const detail = { item: item('tst-a'), description: 'About', preparation: [], parameters: [] };
    const { catalog } = setup({ answers: { '/catalog/items/tst-a': () => json(detail) } });
    await expect(catalog.detail('tst-a')).resolves.toMatchObject({ item: { id: 'tst-a' } });
  });

  it('paces requests: the first goes at once, then one per interval', async () => {
    const { catalog, sleep } = setup({
      intervalMs: 1000,
      memo: false,
      answers: { '/catalog/items': () => json([item('a')]) },
    });
    await catalog.items();
    await catalog.items();
    await catalog.items();
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it('never sleeps when the interval is zero', async () => {
    const { catalog, sleep } = setup({
      intervalMs: 0,
      memo: false,
      answers: { '/catalog/items': () => json([item('a')]) },
    });
    await catalog.items();
    await catalog.items();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('ready() resolves for a valid catalogue', async () => {
    const { catalog } = setup({
      answers: {
        '/catalog/items': () => json([item('a')]),
        '/catalog/categories': () => json([{ id: 'cat-a', name: 'A' }]),
      },
    });
    await expect(catalog.ready()).resolves.toBeUndefined();
  });

  it('ready() rejects when categories is not an array', async () => {
    const { catalog } = setup({
      answers: {
        '/catalog/items': () => json([item('a')]),
        '/catalog/categories': () => json({ categories: [] }),
      },
    });
    await expect(catalog.ready()).rejects.toThrow(/\[forum-website prerender\]/);
  });
});
