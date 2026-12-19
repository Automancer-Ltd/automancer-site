// Tell search engines which pages a release changed, the moment it is live (IndexNow, t26811).
//
// Google finds a changed page by crawling it again; the IndexNow engines (Bing, and through Bing's
// index ChatGPT search, Copilot and DuckDuckGo, plus Yandex, Seznam, Naver and Yep, which share every
// submission with each other) are told instead. Without this a new field note waited for a crawler
// to come back on its own. The protocol is https://www.indexnow.org/documentation: the site
// proves it owns the host by serving `/<key>.txt` holding the key (src/pages/[indexnowKey].txt.ts),
// and posts the URLs that were added, updated or deleted. The key is public by design; it only
// shows that whoever submits URLs for automancer.uk can also publish files there.
//
// Two steps, because only the build can see the release before it is live:
//   --plan   (deploy.yml attest job, before the deploy) compares the build with what production
//            serves now, page by page, on everything a search result is made from: the page's words
//            (`contentSha256` in /api/pages.json, the same hash that dates pages,
//            src/integrations/page-dates.ts) and its search listing (`searchListing()`: the <title>,
//            meta description and robots, canonical URL and structured data in its <head>). New,
//            changed and removed pages are the release's changes. When production does not yet
//            serve the key (the first release that announces, or a new key), or cannot be read,
//            every page in the sitemap is announced. Writes `urls=<JSON array>` to $GITHUB_OUTPUT.
//   --submit (deploy.yml journey job, once production serves the release) checks that production
//            serves the key file, then posts the planned URLs (INDEXNOW_URLS, a JSON array).
//
// usage, from the repository root:
//   node ops/indexnow.mjs --plan --dist=dist [--from=https://automancer.uk]   (--from may be a local
//        copy, such as `pnpm run serve` on an earlier build: pages are read at its address)
//   INDEXNOW_URLS='["https://automancer.uk/"]' node ops/indexnow.mjs --submit [--from=https://automancer.uk] [--dry-run]
//
// A release is never held back by a search engine: if the engine is busy (429), down (5xx) or
// unreachable, --submit warns and exits 0. It exits 1 when the engine refuses the request itself
// (400, 403 key not valid, 422 URL not on the host): those are this site's faults.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const HOST = 'automancer.uk';
export const SITE = `https://${HOST}`;
// 8 to 128 of a-z, A-Z, 0-9 and '-' (the protocol). Changing it re-announces every page once.
export const INDEXNOW_KEY = '66b4dcf893fce47c732bb1db048576ff';
export const KEY_PATH = `/${INDEXNOW_KEY}.txt`;
// The shared endpoint: one submission reaches every participating engine.
export const ENDPOINT = 'https://api.indexnow.org/indexnow';
// One post takes at most 10,000 URLs.
const MAX_URLS = 10_000;
const TIMEOUT_MS = 20_000;

/**
 * The page URLs a built sitemap lists, in its order.
 * @param {string} dist
 */
export function sitemapUrls(dist) {
  /** @type {string[]} */
  const urls = [];
  for (const name of fs.readdirSync(dist).filter((n) => /^sitemap-\d+\.xml$/.test(n)).sort()) {
    const xml = fs.readFileSync(path.join(dist, name), 'utf8');
    for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) urls.push(m[1]);
  }
  return urls;
}

/**
 * url -> contentSha256 from a page index body ({ pages: [...] }).
 * @param {{ pages?: Array<{ url?: unknown, contentSha256?: unknown } | null> } | null | undefined} index
 */
export function wordHashes(index) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const page of index?.pages ?? []) {
    if (typeof page?.url === 'string' && typeof page?.contentSha256 === 'string') out.set(page.url, page.contentSha256);
  }
  return out;
}

// What a search engine lists a page by, besides its words. A release that changed only these
// announced nothing until t29005: t27598 gave 22 pages their whole <title> and description and
// announced them by hand; t28281 added breadcrumbs to 32 pages' structured data unannounced.
const LISTING = /<title>[\s\S]*?<\/title>|<meta name="(?:description|robots)"[^>]*>|<link rel="canonical"[^>]*>|<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/g;

/**
 * A page's search listing: its <title>, meta description and robots, canonical link and JSON-LD, from its <head>.
 * @param {string} html
 */
export function searchListing(html) {
  const end = html.indexOf('</head>');
  return (html.slice(0, end < 0 ? undefined : end).match(LISTING) ?? []).join('\n');
}

/** @typedef {{ words: string, listing: string | undefined }} PageState */

/**
 * The URLs a release announces, each with why. `sitemap` is the build's page URLs; `built` and
 * `served` are its and production's url -> { words, listing } (served null when production could
 * not be read; a served listing is undefined when that page could not be read, and the page is
 * announced). `keyServed` is whether production already serves the key. Pure.
 * @param {{ sitemap: string[], built: Map<string, PageState>, served: Map<string, PageState> | null, keyServed: boolean }} input
 * @returns {{ reason: string, urls: string[], why: string[] }}
 */
export function plan({ sitemap, built, served, keyServed }) {
  if (!served || !keyServed) {
    const reason = served ? 'production does not serve the key yet' : 'production could not be read';
    return { reason, urls: [...sitemap], why: sitemap.map(() => reason) };
  }
  const listed = new Set(sitemap);
  /** @type {string[]} */
  const urls = [];
  /** @type {string[]} */
  const why = [];
  /** @param {string} url @param {string} what */
  const add = (url, what) => (urls.push(url), why.push(what));
  for (const url of sitemap) {
    const page = built.get(url);
    // A sitemap page with no published hash cannot be compared; it is announced with every page.
    if (page?.words === undefined) continue;
    const was = served.get(url);
    if (!was) add(url, 'new page');
    else {
      const changed = [was.words !== page.words && 'words', was.listing !== page.listing && 'search listing'].filter(Boolean);
      if (changed.length) add(url, changed.join(' and '));
    }
  }
  // A page production lists that this release no longer builds was deleted: engines drop it.
  for (const url of served.keys()) if (!listed.has(url) && !built.has(url)) add(url, 'removed');
  return { reason: 'pages whose words or search listing changed, were added or were removed', urls, why };
}

/**
 * @param {string} url
 * @param {typeof fetch} fetchImpl
 * @param {Record<string, string>} [headers]
 */
async function get(url, fetchImpl, headers = {}) {
  const res = await fetchImpl(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: res.status, body: await res.text() };
}

/**
 * The built page file a sitemap URL is served from.
 * @param {string} dist
 * @param {string} url
 */
const pageFile = (dist, url) => path.join(dist, decodeURIComponent(new URL(url).pathname), 'index.html');

/**
 * The search listing `from` serves for a page URL, or undefined when it cannot be read.
 * @param {string} from
 * @param {string} url
 * @param {typeof fetch} fetchImpl
 */
async function servedListing(from, url, fetchImpl) {
  try {
    const { status, body } = await get(`${from}${new URL(url).pathname}`, fetchImpl, { accept: 'text/html' });
    return status === 200 ? searchListing(body) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `from` serves the key file holding exactly the key.
 * @param {string} from
 * @param {typeof fetch} [fetchImpl]
 */
export async function keyServedAt(from, fetchImpl = fetch) {
  try {
    const { status, body } = await get(`${from}${KEY_PATH}?for=indexnow`, fetchImpl);
    return status === 200 && body.trim() === INDEXNOW_KEY;
  } catch {
    return false;
  }
}

/**
 * --plan: the URLs this build's release changes, compared with what `from` serves now.
 * @param {{ dist: string, from?: string, fetchImpl?: typeof fetch, log?: (line: string) => void }} options
 */
export async function planRelease({ dist, from = SITE, fetchImpl = fetch, log = console.log }) {
  const index = JSON.parse(fs.readFileSync(path.join(dist, 'api', 'pages.json'), 'utf8'));
  if (fs.readFileSync(path.join(dist, KEY_PATH.slice(1)), 'utf8').trim() !== INDEXNOW_KEY) {
    throw new Error(`indexnow: dist${KEY_PATH} does not hold the key`);
  }
  let served = null;
  try {
    const { status, body } = await get(`${from}/api/pages.json?for=indexnow`, fetchImpl);
    if (status !== 200) throw new Error(`HTTP ${status}`);
    served = wordHashes(JSON.parse(body));
    if (served.size === 0) throw new Error('no page hashes');
  } catch (error) {
    log(`indexnow: could not read ${from}/api/pages.json (${String(error)})`);
    served = null;
  }
  const keyServed = served ? await keyServedAt(from, fetchImpl) : false;
  const sitemap = sitemapUrls(dist);
  /** @type {Map<string, PageState>} */
  const built = new Map();
  for (const [url, words] of wordHashes(index)) {
    const file = pageFile(dist, url);
    built.set(url, { words, listing: fs.existsSync(file) ? searchListing(fs.readFileSync(file, 'utf8')) : undefined });
  }
  let servedPages = null;
  if (served) {
    // Only sitemap pages production lists are read: the others are new, or removed.
    const read = keyServed ? sitemap.filter((url) => served.has(url)) : [];
    const listings = new Map(await Promise.all(read.map(async (url) => /** @type {[string, string | undefined]} */ ([url, await servedListing(from, url, fetchImpl)]))));
    servedPages = new Map([...served].map(([url, words]) => [url, { words, listing: listings.get(url) }]));
  }
  const result = plan({ sitemap, built, served: servedPages, keyServed });
  log(`indexnow: ${result.urls.length} URL(s) to announce (${result.reason})`);
  result.urls.forEach((url, i) => log(`  ${url} (${result.why[i]})`));
  return result;
}

/**
 * --submit: post `urls` once `from` serves the key. Returns { ok, status, message }; ok is false
 * only for a refusal that is this site's fault.
 * @param {{ urls: string[], from?: string, endpoint?: string, fetchImpl?: typeof fetch, dryRun?: boolean }} options
 * @returns {Promise<{ ok: boolean, status: number | null, message: string, warn?: boolean }>}
 */
export async function submit({ urls, from = SITE, endpoint = ENDPOINT, fetchImpl = fetch, dryRun = false }) {
  if (urls.length === 0) return { ok: true, status: null, message: 'nothing to announce: no page changed' };
  const foreign = urls.filter((u) => new URL(u).host !== HOST);
  if (foreign.length) return { ok: false, status: null, message: `not on ${HOST}: ${foreign.join(', ')}` };
  if (!(await keyServedAt(from, fetchImpl))) {
    return { ok: false, status: null, message: `${from}${KEY_PATH} does not answer 200 with the key; engines would refuse it (403)` };
  }
  const body = { host: HOST, key: INDEXNOW_KEY, keyLocation: `${SITE}${KEY_PATH}`, urlList: urls.slice(0, MAX_URLS) };
  if (dryRun) return { ok: true, status: null, message: `dry run: would post ${body.urlList.length} URL(s) to ${endpoint}` };
  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return { ok: true, warn: true, status: null, message: `${endpoint} unreachable (${String(error)}); not announced` };
  }
  const detail = (await res.text()).slice(0, 300).replace(/\s+/g, ' ').trim();
  const posted = `${body.urlList.length} URL(s)`;
  if (res.status === 200) return { ok: true, status: 200, message: `${posted} announced` };
  if (res.status === 202) return { ok: true, status: 202, message: `${posted} received; the engine is still checking the key` };
  if (res.status === 429 || res.status >= 500) {
    return { ok: true, warn: true, status: res.status, message: `${endpoint} answered ${res.status}; not announced ${detail}` };
  }
  return { ok: false, status: res.status, message: `${endpoint} refused the request with ${res.status} ${detail}` };
}

/** @param {string} name */
function arg(name) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return undefined;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
}

/**
 * The value of `--name=value`, or undefined when the flag is absent or has no value.
 * @param {string} name
 */
function argValue(name) {
  const value = arg(name);
  if (value === true) throw new Error(`--${name} needs a value: --${name}=<value>`);
  return value;
}

async function main() {
  const from = (argValue('from') || SITE).replace(/\/$/, '');
  if (arg('plan')) {
    const { urls } = await planRelease({ dist: argValue('dist') || 'dist', from });
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `urls=${JSON.stringify(urls)}\n`);
    return 0;
  }
  if (arg('submit')) {
    const urls = JSON.parse(process.env.INDEXNOW_URLS || '[]');
    if (!Array.isArray(urls) || urls.some((u) => typeof u !== 'string')) throw new Error('INDEXNOW_URLS must be a JSON array of URLs');
    const result = await submit({ urls, from, dryRun: Boolean(arg('dry-run')) });
    const line = `indexnow: ${result.message}`;
    console.log(result.warn ? `::warning::${line}` : result.ok ? line : `::error::${line}`);
    for (const url of urls) console.log(`  ${url}`);
    return result.ok ? 0 : 1;
  }
  console.error('usage: node ops/indexnow.mjs --plan --dist=dist | --submit [--dry-run]');
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  );
}
