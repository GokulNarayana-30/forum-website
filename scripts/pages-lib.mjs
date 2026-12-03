// Pure helpers for prepare-pages.mjs (audit I4). No node: imports, so the website's Vitest (jsdom)
// suite can load and test them (src/app/static-pages.spec.ts).

/** Prerendered public pages, by route path ('' is the home page). */
export const STATIC_PAGES = ['', 'tests', 'help', 'privacy', 'terms', 'delete-account'];

/** Private or per-visitor pages: rendered only in the browser, never prerendered, never indexed. */
export const CLIENT_ONLY_ROUTES = [
  'cart',
  'sign-in',
  'auth/callback',
  'checkout',
  'payment-status',
  'confirmation',
  'bookings',
  'reports',
  'account',
  'chat',
];

/** The one prerendered route with a parameter: one page per catalogue item. */
export const DETAIL_ROUTE = 'tests/:id';

/** Same rule as isSafeItemId in src/app/core/server-catalog.ts: a safe path segment and file name. */
export function isSafeItemId(id) {
  return (
    typeof id === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) &&
    id.toLowerCase() !== 'index'
  );
}

/** The public URL of a page: origin + base path + route path ('' is the home page). */
export function pageUrl(origin, base, path) {
  return origin.replace(/\/$/, '') + base + path;
}

function escapeAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

const ROBOTS_META = /<meta\s+name="robots"[^>]*>/gi;
const CANONICAL_LINK = /<link\s+rel="canonical"[^>]*>/gi;

function insertBeforeHeadEnd(html, tag) {
  const at = html.indexOf('</head>');
  if (at < 0) throw new Error('The page has no closing </head> tag.');
  return html.slice(0, at) + tag + html.slice(at);
}

/** True when the page's robots meta says noindex. */
export function isNoindex(html) {
  const match = /<meta\s+name="robots"\s+content="([^"]*)"/i.exec(html);
  return !!match && /(^|,)\s*noindex\s*(,|$)/i.test(match[1]);
}

/** The page with exactly one canonical link to url, just before </head>. */
export function withCanonical(html, url) {
  if (html.indexOf('</head>') < 0) throw new Error('The page has no closing </head> tag.');
  return insertBeforeHeadEnd(
    html.replace(CANONICAL_LINK, ''),
    `<link rel="canonical" href="${escapeAttribute(url)}">`,
  );
}

/** The page with its robots meta set to noindex,nofollow. */
export function withNoindex(html) {
  const tag = '<meta name="robots" content="noindex,nofollow">';
  ROBOTS_META.lastIndex = 0;
  if (ROBOTS_META.test(html)) {
    let first = true;
    return html.replace(ROBOTS_META, () => {
      if (!first) return '';
      first = false;
      return tag;
    });
  }
  return insertBeforeHeadEnd(html, tag);
}

function escapeXml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** A sitemaps.org sitemap listing the URLs in the given order. */
export function sitemapXml(urls) {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((url) => `  <url><loc>${escapeXml(url)}</loc></url>\n`).join('') +
    '</urlset>\n'
  );
}

/** The unique test ids a page links to (href="/tests/<id>", at any base path). */
export function linkedTestIds(html) {
  const ids = new Set();
  for (const match of html.matchAll(/href="[^"]*?\/tests\/([^"/?#]+)"/g)) ids.add(match[1]);
  return [...ids];
}

/**
 * What is wrong with a prerendered catalogue page, if anything: kind 'detail' is a tests/<id>
 * page, kind 'tests' the tests listing. An empty list means the page can be published.
 */
export function catalogPageProblems(kind, html) {
  const problems = [];
  if (html.includes('Preview catalog')) problems.push('shows the preview catalogue');
  if (html.includes('Sample catalog')) problems.push('shows the sample catalogue');
  if (isNoindex(html)) problems.push('is marked noindex');
  if (kind === 'detail') {
    if (/<title>\s*Test details \| Forum Labs\s*<\/title>/.test(html))
      problems.push("has the generic 'Test details | Forum Labs' title");
    if (html.includes('Test unavailable')) problems.push("shows 'Test unavailable'");
    if (html.includes('Loading test details')) problems.push("shows 'Loading test details'");
  } else if (kind === 'tests') {
    if (linkedTestIds(html).length === 0) problems.push('links no test page');
  } else {
    problems.push(`unknown page kind '${kind}'`);
  }
  return problems;
}
