// Prepares the browser build for GitHub Pages, a static host at a domain root or under a sub-path.
// Usage: node scripts/prepare-pages.mjs <browser-dir> <base-path>   (base like / or /forum-website/)
// Every step is idempotent: running it twice on the same build gives the same files.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import {
  CLIENT_ONLY_ROUTES,
  catalogPageProblems,
  isNoindex,
  isSafeItemId,
  linkedTestIds,
  pageUrl,
  sitemapXml,
  withCanonical,
  withNoindex,
} from './pages-lib.mjs';

const [dir, base] = process.argv.slice(2);
if (!dir || !base || !base.startsWith('/') || !base.endsWith('/')) {
  console.error('Usage: node scripts/prepare-pages.mjs <browser-dir> </base-path/>');
  process.exit(1);
}

function stop(message, details = []) {
  console.error(`[prepare-pages] ${message}`);
  for (const line of details.slice(0, 10)) console.error(`  ${line}`);
  if (details.length > 10) console.error(`  ... and ${details.length - 10} more`);
  console.error('Nothing should be published from this build.');
  process.exit(1);
}

/** Every file under root, skipping the assets folder (fonts and images, no HTML). */
function walk(root, at = root) {
  const files = [];
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const full = join(at, entry.name);
    if (entry.isDirectory()) {
      if (at === root && entry.name === 'assets') continue;
      files.push(...walk(root, full));
    } else files.push(full);
  }
  return files;
}
const toPath = (file) => relative(dir, file).split(sep).join('/');

// 1. The font files are referenced as /assets/... in styles.scss, which the build leaves untouched,
// and the build copies that into the pages' inline styles and a preload link. Under a sub-path
// every such reference must point inside it. Prerendered pages sit at any depth (tests/<id>/).
let rewritten = 0;
for (const file of walk(dir).filter((f) => f.endsWith('.css') || f.endsWith('.html'))) {
  const text = readFileSync(file, 'utf8');
  const next = text
    .replaceAll('url(/assets/', `url(${base}assets/`)
    .replaceAll('"/assets/', `"${base}assets/`);
  if (next !== text) {
    writeFileSync(file, next);
    rewritten += 1;
  }
}
if (rewritten === 0 && base !== '/') {
  stop('Nothing referenced /assets/: the font path fix is no longer needed or broke.');
}

// A static host answers an unknown path with 404.html. The client-rendered shell lets the router
// open the page when it is opened directly or reloaded (with a 404 status).
if (!existsSync(join(dir, 'index.csr.html'))) stop('index.csr.html is missing from the build.');
const shell = readFileSync(join(dir, 'index.csr.html'), 'utf8');
copyFileSync(join(dir, 'index.csr.html'), join(dir, '404.html'));

// 2. The site's own address, for canonical links and the sitemap.
const cnameFile = join(dir, 'CNAME');
if (!existsSync(cnameFile)) stop('CNAME is missing from the build (public/CNAME).');
const host = readFileSync(cnameFile, 'utf8').trim();
if (
  !/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(host)
)
  stop(`CNAME does not hold a plain host name: ${JSON.stringify(host)}.`);
const origin = `https://${host}`;

// 3. The prerendered pages: the root index.html ('') and every folder holding an index.html.
const pages = walk(dir)
  .filter((f) => f.endsWith(`${sep}index.html`) || toPath(f) === 'index.html')
  .map((f) => toPath(dirname(f)))
  .map((p) => (p === '.' ? '' : p))
  .sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a < b ? -1 : a > b ? 1 : 0));
const pageFile = (path) => join(dir, path, 'index.html');
const testIds = [];
const unsafe = [];
for (const path of pages.filter((p) => p.startsWith('tests/'))) {
  const id = path.slice('tests/'.length);
  if (isSafeItemId(id)) testIds.push(id);
  else unsafe.push(path);
}
if (unsafe.length) stop('Prerendered test page(s) with an unsafe address:', unsafe);

// 4. Guards: never publish a site without its public pages or with broken catalogue pages.
const required = ['privacy', 'terms', 'help', 'delete-account', 'tests'];
const missing = required.filter((path) => !pages.includes(path));
if (missing.length) stop(`Prerendered page(s) missing: ${missing.join(', ')}.`);
if (testIds.length === 0) stop('No test page was prerendered (tests/<id>).');

const listing = readFileSync(pageFile('tests'), 'utf8');
const problems = catalogPageProblems('tests', listing).map((p) => `tests: ${p}`);
for (const id of testIds) {
  const html = readFileSync(pageFile(`tests/${id}`), 'utf8');
  problems.push(...catalogPageProblems('detail', html).map((p) => `tests/${id}: ${p}`));
}
if (problems.length) stop('Prerendered catalogue page(s) are not fit to publish:', problems);

const unlinked = linkedTestIds(listing).filter((id) => !testIds.includes(id));
if (unlinked.length)
  stop(
    'The tests page links test(s) that have no prerendered page:',
    unlinked.map((id) => `/tests/${id}`),
  );

const prerenderedPrivate = CLIENT_ONLY_ROUTES.filter((route) => existsSync(pageFile(route)));
if (prerenderedPrivate.length)
  stop(
    'Private page(s) were prerendered; they must render only in the browser:',
    prerenderedPrivate,
  );

// 5. Canonical links, and <path>.html copies: GitHub Pages answers /<path> with a redirect to
// /<path>/, but serves <path>.html at /<path> directly with 200 (Play Console checks the privacy
// policy and account-deletion links; search engines get every test page).
for (const path of pages) {
  const file = pageFile(path);
  const html = withCanonical(readFileSync(file, 'utf8'), pageUrl(origin, base, path));
  writeFileSync(file, html);
  if (path !== '') writeFileSync(join(dir, `${path}.html`), html);
}

// 6. Private pages: the empty client shell, marked noindex, so a direct load or a reload answers
// 200 and the router opens the page in the browser.
const privateShell = withNoindex(shell);
for (const route of CLIENT_ONLY_ROUTES) {
  const file = join(dir, `${route}.html`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, privateShell);
}

// 7. The sitemap lists every prerendered page that may be indexed, home first.
const indexable = pages.filter((path) => !isNoindex(readFileSync(pageFile(path), 'utf8')));
writeFileSync(join(dir, 'sitemap.xml'), sitemapXml(indexable.map((p) => pageUrl(origin, base, p))));

// 8. robots.txt must point search engines at this sitemap.
const robotsFile = join(dir, 'robots.txt');
const sitemapLine = `Sitemap: ${pageUrl(origin, base, 'sitemap.xml')}`;
if (!existsSync(robotsFile) || !readFileSync(robotsFile, 'utf8').includes(sitemapLine))
  stop(`robots.txt must contain '${sitemapLine}'.`);

// 9. No Jekyll processing of the build output.
writeFileSync(join(dir, '.nojekyll'), '');
console.log(
  `Pages build ready in ${dir} (base ${base}, ${rewritten} file(s) updated): ` +
    `${testIds.length} test page(s), ${CLIENT_ONLY_ROUTES.length} client page(s), ` +
    `${indexable.length} sitemap URL(s).`,
);
