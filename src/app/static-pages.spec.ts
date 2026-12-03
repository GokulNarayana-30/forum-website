import { describe, expect, it } from 'vitest';
import {
  CLIENT_ONLY_ROUTES,
  DETAIL_ROUTE,
  STATIC_PAGES,
  catalogPageProblems,
  isNoindex,
  isSafeItemId as pagesIsSafeItemId,
  linkedTestIds,
  pageUrl,
  sitemapXml,
  withCanonical,
  withNoindex,
} from '../../scripts/pages-lib.mjs';
import { routes } from './app.routes';
import { isSafeItemId } from './core/server-catalog';

const page = (head: string, body = '') =>
  `<!doctype html><html><head><title>x</title>${head}</head><body>${body}</body></html>`;

describe('static pages step (prepare-pages helpers)', () => {
  it('builds page URLs for the root and a sub-path base', () => {
    expect(pageUrl('https://forumlabs.in', '/', '')).toBe('https://forumlabs.in/');
    expect(pageUrl('https://forumlabs.in', '/', 'tests/cbc')).toBe(
      'https://forumlabs.in/tests/cbc',
    );
    expect(pageUrl('https://x.io', '/forum-website/', 'tests')).toBe(
      'https://x.io/forum-website/tests',
    );
  });

  it('adds one canonical link, replaces an old one and is idempotent', () => {
    const once = withCanonical(page(''), 'https://forumlabs.in/tests');
    expect(once).toContain('<link rel="canonical" href="https://forumlabs.in/tests"></head>');
    expect(withCanonical(once, 'https://forumlabs.in/tests')).toBe(once);
    const replaced = withCanonical(once, 'https://forumlabs.in/help');
    expect(replaced.match(/rel="canonical"/g)?.length).toBe(1);
    expect(replaced).toContain('href="https://forumlabs.in/help"');
  });

  it('escapes the canonical URL and needs a closing head tag', () => {
    expect(withCanonical(page(''), 'https://x.io/a?b=1&c="2"')).toContain(
      'href="https://x.io/a?b=1&amp;c=&quot;2&quot;"',
    );
    expect(() => withCanonical('<html><body></body></html>', 'https://x.io/')).toThrow();
  });

  it('marks a page noindex, idempotently, and reads the robots meta', () => {
    const indexed = page('<meta name="robots" content="index,follow">');
    const hidden = withNoindex(indexed);
    expect(hidden).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(hidden).not.toContain('index,follow"');
    expect(withNoindex(hidden)).toBe(hidden);
    expect(withNoindex(page(''))).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(isNoindex(hidden)).toBe(true);
    expect(isNoindex(indexed)).toBe(false);
    expect(isNoindex(page(''))).toBe(false);
  });

  it('writes a sitemap with one loc per URL in order', () => {
    const xml = sitemapXml(['https://forumlabs.in/', 'https://forumlabs.in/tests?a=1&b=2']);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
    const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(['https://forumlabs.in/', 'https://forumlabs.in/tests?a=1&amp;b=2']);
  });

  it('finds the linked test ids', () => {
    const html =
      '<a href="/tests/a">A</a><a href="/forum-website/tests/b">B</a><a href="/tests/a">A</a>' +
      '<a href="/tests">All</a><a href="/tests?category=x">Cat</a>';
    expect(linkedTestIds(html)).toEqual(['a', 'b']);
  });

  it('reports detail pages that are not a real test page', () => {
    const good = page('<meta name="robots" content="index,follow">', '<h1>HbA1c</h1>').replace(
      '<title>x</title>',
      '<title>HbA1c | Forum Labs</title>',
    );
    expect(catalogPageProblems('detail', good)).toEqual([]);
    for (const bad of [
      good.replace('HbA1c | Forum Labs', 'Test details | Forum Labs'),
      good.replace('<h1>HbA1c</h1>', '<h1>Test unavailable</h1>'),
      good.replace('<h1>HbA1c</h1>', '<h1>Loading test details…</h1>'),
      good.replace('<h1>HbA1c</h1>', '<p>Sample price · Preview catalog</p>'),
      withNoindex(good),
    ])
      expect(catalogPageProblems('detail', bad).length).toBeGreaterThan(0);
  });

  it('reports a tests page from the sample catalogue or without test links', () => {
    const good = page('', '<a href="/tests/a">A</a>');
    expect(catalogPageProblems('tests', good)).toEqual([]);
    expect(
      catalogPageProblems('tests', page('', '<a href="/tests/a">A</a> · Sample catalog')).length,
    ).toBeGreaterThan(0);
    expect(
      catalogPageProblems('tests', page('', '<a href="/tests">All</a>')).length,
    ).toBeGreaterThan(0);
  });

  it('agrees with the build-time catalogue on safe ids', () => {
    for (const id of [
      'p-basic-health-package',
      'tst-hba1c',
      't-24-hour-urinary-creatinine',
      '',
      '../x',
      'a/b',
      'a b',
      '-x',
      'index',
      'INDEX',
      'a'.repeat(129),
    ])
      expect(pagesIsSafeItemId(id)).toBe(isSafeItemId(id));
  });

  it('places every route in exactly one publishing group', () => {
    const groups = [STATIC_PAGES, CLIENT_ONLY_ROUTES, [DETAIL_ROUTE]];
    for (const route of routes) {
      if (route.path === '**') continue;
      const homes = groups.filter((g) => (g as readonly string[]).includes(route.path ?? ''));
      expect(homes.length, `route '${route.path}'`).toBe(1);
    }
    expect(
      STATIC_PAGES.filter((p) => (CLIENT_ONLY_ROUTES as readonly string[]).includes(p)),
    ).toEqual([]);
  });
});
