import { frameLifecycle, newerRelease, pageMachine, purgeRelease, reportLifecycle } from './lifecycles.ts';
import { initialTransition } from 'xstate';
import { KEPT_TAG, PURGE_URL, workersStore, PurgeFailed } from './store.ts';
import { CHECK_PERMISSIONS, PAGE_PERMISSIONS } from './permissions.ts';
export { KEPT_TAG, PURGE_URL };
import { BadOrigin, InvalidReleaseToken, UnauthorizedWorkflow, PurgeNotConfigured, PagesUnavailable, UploadFailed, ReportTooLarge, InvalidEnvelope, UnsignedReport } from './failures.ts';
import { Context as Services, Effect, Option } from 'effect';
import { reportException, reportFrame, browserEvent, emptyDiagnostic, envelopeHeader, itemHeader, keySet, storedHeaders, pageHeader, tokenClaims, tokenHeader } from './schema.ts';

// Edge Worker in front of GitHub Pages for automancer.uk (route automancer.uk/*).
//
// GitHub Pages serves fixed files, so it cannot answer per request. This
// Worker adds only what needs that, and only from files the build already
// publishes:
//   - Accept: text/markdown on a page with a Markdown twin gets the twin,
//     with the same Brotli copy and cache validators as the direct .md URL.
//   - A 404 asked for as Markdown gets a Markdown body pointing at the indexes.
//   - Errors under /api/ are RFC 9457 application/problem+json.
//   - /.well-known/api-catalog gets its RFC 9727 media type.
//   - Plain HTTP is redirected to HTTPS, as GitHub Pages did before the proxy.
//   - www.automancer.uk gets one 301 to the same path on automancer.uk.
//   - A legacy *.html URL gets one real 301 to its page.
//   - Every HTML page has the lock the build puts in it for the GitHub Pages
//     copy taken out (OFFSITE_LOCK), so it is drawn only here.
//   - HTML is served as a whole page because that transform changes byte offsets.
//   - The display font's HTML preload is also sent in the response headers.
//   - Every response, HTML, Markdown, JSON, error or redirect, carries the
//     same SECURITY_HEADERS, so people and machines get the same answers.
//   - Fingerprinted files are cached for a year and fonts and images for a
//     day, in browsers and at the edge (cachePolicy; t18923), their Brotli
//     copies included (edgeKept; t28262).
//   - GitHub Pages is asked for the file only: none of the visitor's query,
//     IP address, cookies, Referer or browser details go with it.
//   - A browser that takes Brotli gets the copy the build compressed at the
//     highest level (BROTLI_TYPES, src/integrations/precompress.ts), not
//     Cloudflare's quicker on-the-fly compression: about a quarter fewer bytes.
//   - A page's error report is posted here (ERROR_TUNNEL) and passed on to the
//     one Sentry project, without the visitor's IP address, signed with a key
//     only this Worker holds (errorReport).
//   - Every response names the source this Worker was deployed from
//     (EDGE_SOURCE_HEADER), so a release can prove it is the reviewed file.
//   - A page a browser asks for is served from this data centre's cache at
//     once and fetched again from Pages after each answer, so a visitor never
//     waits for GitHub's cold cache (keptPage, PAGE_CACHE_HEADER; t25774). A
//     copy kept before the newest release seen here is fetched again instead
//     of served (RELEASE_KEY, t26545). A view that teaches a data centre a new
//     release keeps every sitemap page of it there too (warmRelease, t26986).
//     When a release or a restore goes live, its workflow tells this Worker
//     (RELEASE_HOOK) and every data centre drops the pages it kept, so none
//     serves a page from before it (t33984).
//   - check.automancer.uk (CHECK_HOST) answers only the contact form's security
//     check frame, so Cloudflare's Turnstile script never runs in a page of the
//     site and cannot read the form (securityCheck, t27305).
//   - mta-sts.automancer.uk (MTA_STS_HOST) answers only the domain's MTA-STS
//     policy (RFC 8461), which tells mail servers sending to @automancer.uk,
//     enquiries from the contact form included, to deliver only over TLS to
//     Google's verified servers, and enforces it (mtaStsPolicy, t29449, t34473).
// Everything else passes through untouched. Deploy and undo: docs/DEPLOYMENT.md.
//
// The files come from the GitHub Pages project address (PAGES), not from
// automancer.uk itself (t22925). The Pages site has no custom domain, so GitHub
// serves it on its own *.github.io certificate, which GitHub renews. While
// automancer.uk was the Pages custom domain, GitHub could not renew that
// certificate behind Cloudflare's proxy: every renewal meant hours with the
// proxy off, and a missed one would have answered 526 on every page.
//
// The build bundles this module into ops/edge/worker.js. Cloudflare runs those
// exact bytes with the compatibility date in ops/edge/release.ts (t21891). Until then it ran as a
// rewritten service-worker script with no date, on the 2021 runtime.
//
// The type checker reads this file as it reads src/ (checkJs, t29853). The web platform's types
// come from the DOM library; what the Workers runtime adds to them is named here, so a misspelt
// binding, fetch option or Response option fails `pnpm run check` instead of production.

/**
 * The bindings ops/edge/deploy.sh gives every version, and the journey's CHECK_PARENT. Absent in
 * the tests and in ops/edge/local.mjs, which pass none or only some.
 * @typedef {object} Env
 * @property {string} [SENTRY_KEY] the Worker secret that signs error reports (t24883)
 * @property {string} [EDGE_SOURCE] sha256 of the uploaded source (t25749)
 * @property {string} [CHECK_PARENT] who may frame the security check, outside production
 * @property {string} [EDGE_PURGE_TOKEN] the Worker secret that clears kept pages at every data centre (t33984)
 * @property {{ limit(options: { key: string }): Promise<{ success: boolean }> }} [ERROR_REPORTS] the ratelimit binding
 */
/**
 * The context to finish work in after answering. Absent in the tests and in ops/edge/local.mjs.
 * @typedef {{ waitUntil(promise: Promise<unknown>): void }} Context
 */
/** @typedef {Request & { cf?: { clientAcceptEncoding?: string } }} EdgeRequest a request as Cloudflare hands it over */
/** @typedef {RequestInit & { cf?: { cacheEverything?: boolean, cacheTtlByStatus?: Record<string, number> } }} EdgeFetchInit */
/** @typedef {ResponseInit & { encodeBody?: 'automatic' | 'manual' }} EdgeResponseInit */
/** @typedef {CacheStorage & { default?: Cache }} EdgeCaches the Workers Cache API: `default` is this data centre's cache */
/** @typedef {{ browser: string, edge: number }} CachePolicy a lifetime from cachePolicy() */
/** @typedef {{ path: string, type: string }} BuiltFile a copy the build made (brotliFile()) and the type of the file it holds */
/** @typedef {Array<[string, string]>} HeaderList a page's own headers, as a kept copy carries them */
/** @typedef {(headers: Headers | HeaderList, coding?: string) => Promise<unknown>} Learn */

const ORIGIN = 'https://automancer.uk';
// Where the published files are fetched from: the Pages site of
// Automancer-Ltd/automancer-site, which carries no custom domain.
const PAGES_HOST = 'automancer-ltd.github.io';
const PAGES_PATH = '/automancer-site';
// Other names for the site, each sent to the same path on ORIGIN. www was a
// DNS-only CNAME to GitHub, which redirected it while automancer.uk was the
// Pages custom domain; it is now proxied to this Worker instead, so no DNS
// name of the site points at GitHub for someone else's Pages site to claim.
const ALIASES = new Set(['www.automancer.uk']);
const MARKDOWN = 'text/markdown; charset=utf-8';
const PROBLEM = 'application/problem+json';
// RFC 8288 discovery links on every HTML page; each target is a published file.
const PAGE_LINKS = [
  '</sitemap-index.xml>; rel="sitemap"',
  '</llms.txt>; rel="describedby"; type="text/plain"',
  '</openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json"',
  '</.well-known/api-catalog>; rel="api-catalog"',
].join(', ');
// BaseLayout preloads the content-hashed Syne font just after the CSP and lock.
const DISPLAY_FONT_PRELOAD = /<link rel="preload" href="(\/_astro\/syne\.[\w-]{8}\.woff2)" as="font" type="font\/woff2" crossorigin>/;
const PRELOAD_SCAN_BYTES = 4096;

// Sent on every response. ops/verify-production.sh reads these back from
// production, so a change here changes the check there too. HSTS matches the
// automancer.uk zone security_header setting (t15574: 6 months, no
// includeSubDomains), which Cloudflare's edge applies over Worker headers.
// Cross-Origin-Opener-Policy puts every page in its own browsing context group:
// a site that opens automancer.uk in a window gets back a closed handle, so it
// cannot later swap the page for a look-alike, message it or count its frames
// (t22383). Permissions-Policy names every browser feature: pages keep only what they use and
// what the security check frame needs, and refuse the rest (permissions.ts, t36162).
const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=15552000',
  'X-Content-Type-Options': 'nosniff',
  // Keep the address (including a contact query or a mistyped path) out
  // of subsequent requests for scripts, fonts and other pages on this host.
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  'Permissions-Policy': PAGE_PERMISSIONS,
  'Cross-Origin-Opener-Policy': 'same-origin',
};
// The exact source this Worker runs from, so anyone can tell whether production
// is the reviewed ops/edge/worker.js (t25749). ops/edge/deploy.sh hashes the
// bytes it uploads and binds the result as the plain-text EDGE_SOURCE, so the
// module itself stays byte for byte as committed. Every response names it in
// EDGE_SOURCE_HEADER; the release verifier (check_edge_source) compares it with
// the file at the revision it checks and fails when they differ: a merged
// change nobody deployed, a Worker left running from an unmerged branch or a
// working copy, or one uploaded some other way (no binding, so no header).
export const EDGE_SOURCE_HEADER = 'X-Edge-Source';
const EDGE_SOURCE = /^sha256:[0-9a-f]{64}$/;

// The lock every built page carries in its <head> (BaseLayout.astro, t23484):
// it hides the page and says where the site lives. The Worker takes it out of
// every HTML response (unlocked()), so automancer.uk is drawn as built, while
// the GitHub Pages copy keeps it. That copy carries none of SECURITY_HEADERS,
// and its script guard (t23224) does not run in a frame sandboxed without
// allow-scripts, where the whole page, prices and Contact button included,
// used to draw inside a stranger's site. These exact bytes are what the build
// emits and what is removed, so a change here changes both.
export const OFFSITE_LOCK =
  '<style>body>*{display:none!important}body::before{content:"This page is at automancer.uk";display:block;padding:2rem;font:1.25rem/1.5 system-ui,sans-serif}</style>';
/**
 * `html` with its first OFFSITE_LOCK in the <head> taken out, as unlocked() does to a stream.
 * @param {string} html
 */
export function withoutLock(html) {
  const at = html.indexOf(OFFSITE_LOCK);
  const headEnd = html.indexOf('</head>');
  return at !== -1 && (headEnd === -1 || at < headEnd) ? html.slice(0, at) + html.slice(at + OFFSITE_LOCK.length) : html;
}

// Built Brotli copies (t24283). Cloudflare compresses what GitHub Pages sends on
// the fly, quickly and so loosely: Chrome and Firefox got zstd, Safari Brotli,
// both larger than GitHub's own gzip. The build writes `<file>.br` beside every
// file of these types at Brotli's highest level (src/integrations/precompress.ts),
// HTML with OFFSITE_LOCK already taken out, as this Worker would serve it. A
// visitor whose browser takes Brotli gets those bytes untouched: 648,720 →
// 494,045 B for the 32 sitemap pages, and 20,839 → 15,781 B for the home page
// (measured live, 22 Nov 2026). Pages serves `.br` files as plain bytes, so the
// type is the one Pages gives the file itself (the same as ops/edge/local.mjs).
/** @type {Readonly<Record<string, string>>} */
export const BROTLI_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

/**
 * The built Brotli copy for a URL path and the type of the file it holds, or null when the build makes none.
 * @param {string} pathname
 * @returns {BuiltFile | null}
 */
export function brotliFile(pathname) {
  if (pathname.includes('//')) return null;
  const file = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
  const ext = /\.[a-z0-9]+$/.exec(file.slice(file.lastIndexOf('/')))?.[0];
  const type = ext && Object.hasOwn(BROTLI_TYPES, ext) ? BROTLI_TYPES[ext] : null;
  return type ? { path: `${file}.br`, type } : null;
}

/**
 * Whether an Accept-Encoding header takes `wanted` (listed without q=0).
 * @param {string | null | undefined} acceptEncoding
 * @param {string} wanted
 */
export function acceptsCoding(acceptEncoding, wanted) {
  return (acceptEncoding ?? '').toLowerCase().split(',').some((part) => {
    const [coding, ...params] = part.split(';').map((x) => x.trim());
    const q = params.find((p) => p.startsWith('q='));
    return coding === wanted && (q === undefined || Number(q.slice(2)) > 0);
  });
}

/**
 * Whether an Accept-Encoding header takes Brotli (`br` listed without q=0).
 * @param {string | null | undefined} acceptEncoding
 */
export const acceptsBrotli = (acceptEncoding) => acceptsCoding(acceptEncoding, 'br');

// The shared compression dictionary (t26098, RFC 9842). Every page repeats the same frame (about
// 46 KB of inlined CSS, the header, the menu and the footer), so the build writes one dictionary
// per release under DICTIONARY_DIR, the home page as served without its <main>, and every page
// names it in a <link rel="compression-dictionary">. Chromium fetches it once while idle, keeps it
// (USE_AS_DICTIONARY), and then asks for a page with `Available-Dictionary: :<its SHA-256>:` and
// `dcz` in Accept-Encoding. The build's `<page>.dcz` is the page compressed with Zstandard against
// the dictionary, and starts with DCZ_MAGIC and the SHA-256 it was made with; the Worker sends it
// only when that is the hash the browser holds, and the Brotli copy otherwise (a dictionary from
// an earlier release, a browser without one). A second page drops from about 17 KB to 5 KB.
// Cloudflare passes `dcz`, Available-Dictionary and the bytes through untouched (probed on
// workers.dev, 24 Nov 2026), but not Dictionary-ID, so the dictionary carries no id.
export const DICTIONARY_DIR = '_dictionary';
export const DICTIONARY_PATH = /^\/_dictionary\/[0-9a-f]{16}\.txt$/;
export const USE_AS_DICTIONARY = 'match="/*", match-dest=("document")';
export const DCZ_MAGIC = [0x5e, 0x2a, 0x4d, 0x18, 0x20, 0x00, 0x00, 0x00];
const DCZ_HEADER_BYTES = DCZ_MAGIC.length + 32;

/**
 * The SHA-256 an Available-Dictionary header names (a structured-field byte sequence), as hex, or null.
 * @param {string | null | undefined} header
 */
export function availableDictionary(header) {
  const match = /^:([A-Za-z0-9+/]{43}=):$/.exec((header ?? '').trim());
  if (!match) return null;
  return Array.from(atob(match[1]), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

/**
 * The dictionary hash a `dcz` body starts with, as hex, or null when it does not start with DCZ_MAGIC.
 * @param {Uint8Array} bytes
 */
export function dczDictionary(bytes) {
  if (bytes.length < DCZ_HEADER_BYTES || DCZ_MAGIC.some((b, i) => bytes[i] !== b)) return null;
  return Array.from(bytes.subarray(DCZ_MAGIC.length, DCZ_HEADER_BYTES), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Headers that tell the visitor's browser to send reports to a server for days
// after a visit (Network Error Logging and the Reporting API). The pages may
// contact only this site and the error monitor, and a CSP cannot stop these,
// so no response carries one. Cloudflare's own NEL is the zone setting `nel`,
// off on automancer.uk and automancer.co.uk since t22383; this strips any the
// origin adds, and ops/verify-production.sh fails if one is served.
const REPORTING_HEADERS = ['NEL', 'Report-To', 'Reporting-Endpoints'];
// SVG and XML are active documents in browsers when opened directly and carry no
// <meta> tag, so the edge header gives them the same nothing-allowed floor.
const XML_DOCUMENT_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
const XML_CONTENT_TYPE = /^(?:image\/svg\+xml|(?:application|text)\/(?:[a-z0-9.+-]+\+)?xml)\b/i;

// The `redirects` in astro.config.mjs. Pages can only serve them as a 301 to
// /x.html/ and then a meta-refresh stub, which a crawler or agent that follows
// HTTP redirects reads as the page itself. tests/edge-worker.test.ts fails if
// a built stub is missing here or points somewhere else.
const LEGACY_REDIRECTS = new Map([
  ['/services.html', '/services/'],
  ['/about.html', '/about/'],
  ['/book.html', '/contact/'],
  ['/privacy.html', '/privacy/'],
  ['/terms.html', '/terms/'],
]);

// How long browsers and the Cloudflare edge keep a file. GitHub Pages sends
// max-age=600 on everything, so after ten minutes a returning visitor's
// browser asks again for every stylesheet, font and script before it can
// paint. Only files whose URL changes when their bytes change may be kept
// for a year without asking: Astro's /_astro/ files carry a content hash and
// main.js carries the commit as ?v=. Unversioned fonts, images and fonts.css
// are kept for a day and then refreshed in the background, so a changed file
// there reaches every visitor within a day (rename it to make that instant).
// Pages, Markdown, JSON and unversioned scripts keep the origin's ten minutes.
const YEAR = 31536000;
const DAY = 86400;
/** @type {CachePolicy} */
const IMMUTABLE = { browser: `public, max-age=${YEAR}, immutable`, edge: YEAR };
/** @type {CachePolicy} */
const DAILY = { browser: `public, max-age=${DAY}, stale-while-revalidate=${7 * DAY}`, edge: DAY };

/**
 * The browser Cache-Control and edge lifetime (seconds) for a URL, or null to keep the origin's.
 * @param {string} pathname
 * @param {string} search
 * @returns {CachePolicy | null}
 */
export function cachePolicy(pathname, search) {
  if (pathname.startsWith('/_astro/')) return IMMUTABLE;
  if (pathname === '/assets/js/main.js' && /^\?v=[0-9a-f]{7,40}$/.test(search)) return IMMUTABLE;
  // Named by its content, like /_astro/: a new release names a new file.
  if (DICTIONARY_PATH.test(pathname)) return IMMUTABLE;
  if (/^\/assets\/(fonts|images|css)\//.test(pathname)) return DAILY;
  return null;
}

/**
 * `pathname` and `search` on the public site. Never `new URL(path, ORIGIN)`: under
 * the standard URL parser a path that starts with `//` (`//services/`) names
 * another host, so the request would leave for `https://services/`.
 * @param {string} pathname
 * @param {string} [search]
 */
export function atOrigin(pathname, search = '') {
  const out = new URL(ORIGIN);
  out.pathname = pathname;
  out.search = search;
  return out;
}

// Error reports (t24432). src/scripts/sentry.ts posts a page's error report to
// this path on automancer.uk (Sentry's `tunnel` option), and the Worker passes
// it on to the one Sentry project the site reports to. Until then the visitor's
// browser posted it to Sentry itself, so Sentry received their IP address,
// User-Agent, language and Referer with every report, and each page's CSP had
// to let it talk to a third party. Now a page talks only to automancer.uk, and
// Sentry sees Cloudflare's address. The Worker derives a browser family and major
// version at the edge and sends no visitor User-Agent. Reports that ad blockers
// used to stop at Sentry's address now arrive too.
//
// The Worker requires this site's Origin and accepts at most one error per
// request (or an empty verifier diagnostic), with at most 64 KiB read from the body.
// It passes those reports only to SENTRY_INGEST's
// project SENTRY_PROJECT, which ops/verify-production.sh also expects
// (EXPECTED_SENTRY_PROJECT_ID; tests/edge-worker.test.ts holds them equal).
// Anything else is answered here and never leaves.
//
// The key Sentry accepts lives only here (t24883). The DSN in a page's bundle
// names the project but holds no working key: until then it held the project's
// live client key, so anyone could read it from any page and post into the
// error monitor directly, from anywhere, as often as they liked (Sentry answered
// 200), burying real errors and spending the plan's quota. The Worker now signs
// each report with its own key, the Worker secret SENTRY_KEY (never in this
// repository), and Sentry refuses the page's key (403). A report without
// SENTRY_KEY is answered 503 here, never sent with the page's key. Each visitor
// may post ERROR_REPORTS' limit a minute (a ratelimit binding, counted per
// address at the edge and never sent on); past it the SDK is told to wait.
// ops/edge/deploy.sh carries both bindings to every version it uploads.
export const ERROR_TUNNEL = '/_errors';
export const SENTRY_INGEST = 'https://o4511673494732800.ingest.de.sentry.io';
export const SENTRY_PROJECT = '4511769898647632';
// The SDK's reports carry only error type, page and in-app frames (beforeSend in
// src/scripts/sentry.ts): about 1-3 KB. 64 KiB leaves room for a deep stack.
const ERROR_REPORT_MAX_BYTES = 65536;
// What Sentry's answer may tell the SDK: back off (429 with these) or carry on.
const SENTRY_ANSWER_HEADERS = ['Content-Type', 'Retry-After', 'X-Sentry-Rate-Limits'];

const RATE_LIMITED_FOR_SECS = 60;

const ENVELOPE_DSN = `${SENTRY_INGEST}/${SENTRY_PROJECT}`;

const ENCODE = new TextEncoder();
const ERROR_TYPES = new Set([
  'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError',
  'SyntaxError', 'TypeError', 'URIError',
]);
const EVENT_ID = /^[0-9a-f]{32}$/;
const RELEASE_ID = /^[0-9a-f]{40}$/;
const REPORT_PAGE = /^\/(?:[a-z0-9-]+\/|(?:field-notes|work)\/[a-z0-9-]+\/|404\.html)?$/;
const REPORT_SCRIPT = /^\/(?:assets\/js\/main\.js|_astro\/[\w.-]+\.js)$/;
// Chromium-based and iOS browsers can include other browsers' identifiers.
// Prefer their own product tokens before checking Chrome and Safari.
/** @type {Array<[string, RegExp]>} */
const BROWSER_PRODUCTS = [
  ['Edge', /(?:^| )Edg(?:A|iOS)?\/([1-9]\d{0,2})(?=[. ]|$)/],
  ['Opera', /(?:^| )OPR\/([1-9]\d{0,2})(?=[. ]|$)/],
  ['Samsung Internet', /(?:^| )SamsungBrowser\/([1-9]\d{0,2})(?=[. ]|$)/],
  ['Firefox', /(?:^| )(?:Firefox|FxiOS)\/([1-9]\d{0,2})(?=[. ]|$)/],
  ['Chrome', /(?:^| )(?:Chrome|CriOS)\/([1-9]\d{0,2})(?=[. ]|$)/],
  ['Chromium', /(?:^| )Chromium\/([1-9]\d{0,2})(?=[. ]|$)/],
  ['Safari', /(?:^| )Version\/([1-9]\d{0,2})(?=[. ]|$).* Safari\/\d/],
];

/** @param {string | null} userAgent */
function browserContext(userAgent) {
  if (!userAgent) return;
  for (const [name, pattern] of BROWSER_PRODUCTS) {
    const version = pattern.exec(userAgent)?.[1];
    if (version) return { browser: { type: 'browser', name, version } };
  }
}

/** @param {unknown} url */
function reportPath(url) {
  if (typeof url !== 'string' || !url.startsWith(ORIGIN + '/')) return;
  const path = url.split(/[?#]/, 1)[0].slice(ORIGIN.length);
  if (path.length <= 160) return path;
}

/** @param {unknown} value */
function reportNumber(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Rebuild the report at the egress boundary, even if browser-side filtering changes.
 * @param {NonNullable<ReturnType<typeof browserEvent>>} event the page's report: untrusted JSON, every field checked before use
 * @param {string | undefined} eventId
 * @param {string | null} userAgent
 */
function reportEvent(event, eventId, userAgent) {
  const path = reportPath(event.request?.url);
  const page = path && REPORT_PAGE.test(path) ? path : undefined;
  const values = [];
  for (const value of event.exception.values) {
    const exception = Option.getOrNull(reportException(value));
    if (!exception) continue;
    const frames = [];
    if (exception.stacktrace?.frames) {
      for (const raw of exception.stacktrace.frames) {
        const frame = Option.getOrNull(reportFrame(raw));
        if (!frame) continue;
        const file = reportPath(frame.filename);
        if (!file || (file !== page && !REPORT_SCRIPT.test(file))) continue;
        const lineno = reportNumber(frame.lineno);
        const colno = reportNumber(frame.colno);
        if (lineno === undefined && colno === undefined) continue;
        frames.push({ filename: ORIGIN + file, lineno, colno, in_app: true });
      }
    }
    const mechanism = exception.mechanism;
    values.push({
      type: typeof exception.type === 'string' && ERROR_TYPES.has(exception.type) ? exception.type : 'Error',
      value: 'Browser script error',
      mechanism: mechanism && typeof mechanism === 'object' ? {
        type: 'generic',
        handled: typeof mechanism.handled === 'boolean' ? mechanism.handled : undefined,
        exception_id: reportNumber(mechanism.exception_id),
        parent_id: reportNumber(mechanism.parent_id),
        is_exception_group: typeof mechanism.is_exception_group === 'boolean' ? mechanism.is_exception_group : undefined,
      } : undefined,
      stacktrace: { frames },
    });
  }
  if (!values.some(({ stacktrace }) => stacktrace.frames.length > 0)) return null;
  return {
    event_id: eventId,
    timestamp: Number.isFinite(event.timestamp) ? event.timestamp : undefined,
    platform: 'javascript',
    environment: 'production',
    release: typeof event.release === 'string' && RELEASE_ID.test(event.release) ? event.release : undefined,
    request: page ? { url: ORIGIN + page } : undefined,
    contexts: browserContext(userAgent),
    exception: { values },
  };
}

/**
 * Read one browser exception or the verifier's empty diagnostic.
 * @param {Uint8Array} bytes
 * @param {string | null} userAgent
 */
function errorEnvelope(bytes, userAgent) {
  const headerEnd = bytes.indexOf(10);
  if (headerEnd === -1) return null;
  const header = envelopeHeader(bytes.subarray(0, headerEnd));
  if (typeof header?.dsn !== 'string') return null;
  let dsn;
  try {
    dsn = new URL(header.dsn);
  } catch {
    return null;
  }
  if (dsn.origin !== SENTRY_INGEST || dsn.pathname !== `/${SENTRY_PROJECT}` || !dsn.username) return null;

  const itemEnd = bytes.indexOf(10, headerEnd + 1);
  if (itemEnd === -1) return null;
  const item = itemHeader(bytes.subarray(headerEnd + 1, itemEnd));
  if (item?.type !== 'event' && item?.type !== 'client_report') return null;
  const start = itemEnd + 1;
  let end = bytes.length;
  if (item.length === undefined) {
    const newline = bytes.indexOf(10, start);
    if (newline !== -1 && newline !== end - 1) return null;
    if (newline !== -1) end = newline;
  } else {
    if (!Number.isSafeInteger(item.length) || item.length <= 0 || item.length > end - start) return null;
    const boundary = start + item.length;
    if (boundary !== end && (boundary !== end - 1 || bytes[boundary] !== 10)) return null;
    end = boundary;
  }

  const content = bytes.subarray(start, end);
  const event = item.type === 'event' ? browserEvent(content) : null;
  const candidate = [event?.event_id, header.event_id].find((id) => typeof id === 'string' && EVENT_ID.test(id));
  const eventId = typeof candidate === 'string' ? candidate : undefined;
  const payload = item.type === 'event'
    ? event && reportEvent(event, eventId, userAgent)
    : emptyDiagnostic(content);
  if (!payload) return null;
  const encoded = ENCODE.encode(JSON.stringify(payload));
  if (encoded.length > ERROR_REPORT_MAX_BYTES) return null;
  return { eventId, type: item.type, payload: encoded };
}

/**
 * Sign the scrubbed item using the Worker's own key.
 * @param {{ eventId: string | undefined, type: string, payload: Uint8Array }} envelope
 * @param {string} key
 */
function signedEnvelope({ eventId, type, payload }, key) {
  const dsn = new URL(ENVELOPE_DSN);
  dsn.username = key;
  const envelopeHeader = { event_id: eventId, dsn: dsn.toString() };
  const item = { type, length: payload.length };
  const headers = ENCODE.encode(`${JSON.stringify(envelopeHeader)}\n${JSON.stringify(item)}\n`);
  const out = new Uint8Array(headers.length + payload.length);
  out.set(headers);
  out.set(payload, headers.length);
  return out;
}

/**
 * Null if the declared or streamed body is too large. Keep at most 64 KiB of it.
 * @param {Request} request
 */
async function readErrorReport(request) {
  if (!request.body) return new Uint8Array(0);
  if (Number(request.headers.get('Content-Length')) > ERROR_REPORT_MAX_BYTES) {
    request.body.cancel().catch(() => {});
    return null;
  }
  const buffer = new Uint8Array(ERROR_REPORT_MAX_BYTES);
  const reader = request.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return buffer.subarray(0, size);
      if (size + value.byteLength > buffer.byteLength) {
        reader.cancel().catch(() => {});
        return null;
      }
      buffer.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * @param {Request} request
 * @param {string | undefined} key
 */
function prepareReport(request, key) {
  return Effect.gen(function* () {
    const body = yield* Effect.tryPromise({ try: () => readErrorReport(request), catch: () => new UploadFailed() });
    if (!body) return yield* new ReportTooLarge();
    const envelope = errorEnvelope(body, request.headers.get('User-Agent'));
    if (!envelope) return yield* new InvalidEnvelope();
    if (!key) return yield* new UnsignedReport();
    const signed = signedEnvelope(envelope, key);
    if (signed.length > ERROR_REPORT_MAX_BYTES) return yield* new ReportTooLarge();
    return signed;
  });
}

/** @param {UploadFailed | ReportTooLarge | InvalidEnvelope | UnsignedReport} failure */
function reportRefusal(failure) {
  switch (failure._tag) {
    case 'UploadFailed': return problem(400, 'Bad Request', 'The error report upload did not complete.', ERROR_TUNNEL);
    case 'ReportTooLarge': return problem(413, 'Content Too Large', `An error report is at most ${ERROR_REPORT_MAX_BYTES} bytes.`, ERROR_TUNNEL);
    case 'InvalidEnvelope': return problem(400, 'Bad Request', 'An upload must contain one error report for this site’s Sentry project.', ERROR_TUNNEL);
    case 'UnsignedReport': return problem(503, 'Service Unavailable', 'Error reporting is not set up on this edge. The report was not kept.', ERROR_TUNNEL);
  }
}

/**
 * Pass a page's error report on to Sentry, signed with the Worker's key, or answer why it was refused (ERROR_TUNNEL).
 * @param {Request} request
 * @param {Env | undefined} env
 */
function errorReport(request, env) {
  return Effect.gen(function* () {
    if (request.method !== 'POST') {
      const res = problem(405, 'Method Not Allowed', 'Error reports are posted here by this site’s pages.', ERROR_TUNNEL);
      res.headers.set('Allow', 'POST');
      return res;
    }
    // A browser names the page's origin on every POST; another site's page names its own.
    if (request.headers.get('Origin') !== ORIGIN) {
      return problem(403, 'Forbidden', 'Only pages on automancer.uk post error reports here.', ERROR_TUNNEL);
    }
    const limit = env?.ERROR_REPORTS;
    const count = limit ? Effect.promise(() => limit.limit({ key: request.headers.get('CF-Connecting-IP') ?? '' }).then(r => r.success))
      : Effect.succeed(true);
    return /** @type {Response} */ (yield* reportLifecycle(count, prepareReport(request, env?.SENTRY_KEY).pipe(
      Effect.catch(failure => Effect.succeed(reportRefusal(failure))),
    ), bytes => Effect.promise(() => forwardReport(bytes)), () => {
      const res = problem(429, 'Too Many Requests', 'Too many error reports from one visitor. The report was not kept.', ERROR_TUNNEL);
      res.headers.set('Retry-After', String(RATE_LIMITED_FOR_SECS));
      // The Sentry SDK stops sending every kind of report for this long.
      res.headers.set('X-Sentry-Rate-Limits', `${RATE_LIMITED_FOR_SECS}::organization`);
      return res;
    }));
  });
}

/** @param {Uint8Array<ArrayBuffer>} bytes */
async function forwardReport(bytes) {
  const headers = new Headers({
    'Content-Type': 'application/x-sentry-envelope', Origin: ORIGIN, 'User-Agent': 'automancer-site-edge',
  });
  let sentry;
  try {
    sentry = await fetch(`${SENTRY_INGEST}/api/${SENTRY_PROJECT}/envelope/`, {
      method: 'POST', headers, redirect: 'manual', body: bytes,
    });
  } catch {
    return problem(502, 'Upstream error', 'The error monitor could not be reached. The report was not kept.', ERROR_TUNNEL);
  }
  if (sentry.status >= 300 && sentry.status < 400) {
    sentry.body?.cancel().catch(() => {});
    return problem(502, 'Upstream error', 'The error monitor redirected the report. The report was not kept.', ERROR_TUNNEL);
  }
  const answer = new Headers({ 'Cache-Control': 'no-store' });
  for (const name of SENTRY_ANSWER_HEADERS) {
    const value = sentry.headers.get(name);
    if (value !== null) answer.set(name, value);
  }
  return new Response(sentry.body, { status: sentry.status, headers: answer });
}

// Every data centre drops its kept pages when a release goes live (t33984). A data centre serves
// a kept page at once and learns of a release only from the next page it fetches from Pages
// (keptPage), so the first view of a page there after a release got the copy kept before it. On
// a quiet data centre that could be days later: on 9 Dec 2026 Manchester served /services/ and
// /privacy/ as published on 6 Dec, ten publications behind. After a restore (restore.yml) that
// first view would be the bad release the restore took off. So deploy.yml and restore.yml post
// here once production serves their release, and the Worker purges every copy it keeps, at every
// data centre, by its Cache-Tag (KEPT_TAG): the Cache API keeps a copy in one data centre only,
// and Cloudflare's purge by tag is the one way to reach them all. The next view at each data
// centre waits for Pages once, as after any release, and keeps that release's pages again.
//
// No key for this lives in GitHub. The workflow sends its GitHub Actions identity token (OIDC),
// minted for RELEASE_AUDIENCE, and the Worker checks GitHub's signature on it and that it names
// this repository, main, and deploy.yml or restore.yml there. Only the Worker holds a Cloudflare
// key, the Worker secret EDGE_PURGE_TOKEN, which can purge this zone's cache and nothing else.
// A token is good for minutes; replaying one only purges again, which costs one wait for Pages
// per page and data centre and changes no bytes anyone is served.
export const RELEASE_HOOK = '/_edge/release';
export const RELEASE_AUDIENCE = `${ORIGIN}${RELEASE_HOOK}`;
export const GITHUB_OIDC = 'https://token.actions.githubusercontent.com';
const REPOSITORY = 'Automancer-Ltd/automancer-site';
// GitHub's id for the repository: a repository made later under the same name has another.
const REPOSITORY_ID = '1168975390';
export const RELEASE_WORKFLOWS = ['deploy.yml', 'restore.yml'].map((name) => `${REPOSITORY}/.github/workflows/${name}@refs/heads/main`);
// A token GitHub dated a little ahead of this data centre's clock is still taken.
const CLOCK_SKEW_SECS = 60;

/** @param {string} part a base64url segment of a token */
function fromBase64Url(part) {
  const padded = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/**
 * The claims of a GitHub Actions identity token minted for RELEASE_AUDIENCE, signed by GitHub and
 * in date, or null for anything else.
 * @param {string | null} authorization the request's Authorization header
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function githubClaims(authorization) {
  const token = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization ?? '');
  if (!token) return null;
  const [, head, body, signature] = token;
  let header, claims;
  try {
    header = tokenHeader(fromBase64Url(head));
    claims = tokenClaims(fromBase64Url(body));
  } catch {
    return null;
  }
  if (!header || !claims) return null;
  const keys = await fetch(`${GITHUB_OIDC}/.well-known/jwks`).then((res) => (res.ok ? res.json() : null)).catch(() => null);
  const jwk = Option.getOrNull(keySet(keys))?.keys.find((key) => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) return null;
  let signed = false;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    signed = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromBase64Url(signature), new TextEncoder().encode(`${head}.${body}`));
  } catch {
    return null;
  }
  const now = Date.now() / 1000;
  if (!signed || claims.iss !== GITHUB_OIDC || claims.aud !== RELEASE_AUDIENCE) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= now) return null;
  if (typeof claims.nbf === 'number' && claims.nbf > now + CLOCK_SKEW_SECS) return null;
  return claims;
}

/**
 * Whether a token's claims name a release workflow on main of this repository.
 * @param {Record<string, unknown>} claims
 */
export const releaseWorkflow = (claims) =>
  claims.repository_id === REPOSITORY_ID && claims.repository === REPOSITORY && claims.ref === 'refs/heads/main'
  && RELEASE_WORKFLOWS.includes(String(claims.workflow_ref)) && claims.job_workflow_ref === claims.workflow_ref;

/**
 * Purge every page kept at every data centre for a release workflow, or answer why not (RELEASE_HOOK).
 * @param {Request} request
 * @param {Env | undefined} env
 */
function releaseHook(request, env) {
  return Effect.gen(function* () {
    if (request.method !== 'POST') {
      const res = problem(405, 'Method Not Allowed', 'A release workflow of this site posts here when its release is live.', RELEASE_HOOK);
      res.headers.set('Allow', 'POST');
      return res;
    }
    const claims = yield* Effect.promise(() => githubClaims(request.headers.get('Authorization')));
    if (!claims) return yield* new InvalidReleaseToken();
    if (!releaseWorkflow(claims)) return yield* new UnauthorizedWorkflow();
    if (!env?.EDGE_PURGE_TOKEN) return yield* new PurgeNotConfigured();
    const store = workersStore(undefined, env.EDGE_PURGE_TOKEN);
    if (!(yield* purgeRelease(store))) return yield* new PurgeFailed();
    return new Response(`${JSON.stringify({ cleared: KEPT_TAG, workflow: claims.workflow_ref, sha: claims.sha })}\n`, {
      status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  });
}

/**
 * The same `pathname` on the Pages project the files are fetched from.
 * @param {string} pathname
 */
export function atPages(pathname) {
  const out = new URL(`https://${PAGES_HOST}`);
  out.pathname = PAGES_PATH + pathname;
  return out;
}

// The only request headers that change what GitHub Pages answers: validators
// for a 304 and ranges for a 206 on files served byte-for-byte. Pages serves the same file to everyone, so
// it is sent nothing else of the visitor's (t23955). Copying the visitor's
// request, as the Worker did until then, gave GitHub their IP address
// (CF-Connecting-IP, X-Forwarded-For), every cookie a browser holds for
// automancer.uk (including any an estate app scopes to the whole domain),
// the full Referer (on a click between pages, the page and its query, such
// as ?service=), Accept-Language and User-Agent, on every page view.
const CACHE_VALIDATORS = ['If-None-Match', 'If-Modified-Since'];
const PAGES_REQUEST_HEADERS = [...CACHE_VALIDATORS, 'Range', 'If-Range'];

/**
 * The request sent to the Pages project for a visitor's request: its method and PAGES_REQUEST_HEADERS only.
 * @param {URL | string} url
 * @param {Request} request
 * @param {readonly string[]} [names]
 */
export function pagesRequest(url, request, names = PAGES_REQUEST_HEADERS) {
  const headers = new Headers();
  for (const name of names) {
    if (!pageHeader(name)) continue;
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Request(url, { method: request.method, headers });
}

/**
 * The fetch options that keep a file with a lifetime (cachePolicy) in this data centre's cache for
 * that lifetime. Only a found file is kept; a 404 or an error is asked for again next time.
 * cacheEverything makes Cloudflare keep a file whose name it does not cache by default (t28262):
 * every Brotli copy is a `.br` file, so without it the page-load module, the logo and the
 * compression dictionary a browser takes as Brotli came from GitHub on every request
 * (cf-cache-status DYNAMIC), and on a quiet site GitHub's own cache, which keeps a file ten
 * minutes at most, had mostly let it go.
 * @param {CachePolicy | null} policy
 * @returns {EdgeFetchInit}
 */
function edgeKept(policy) {
  return policy ? { cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': policy.edge, '300-599': -1 } } } : {};
}

/** @param {Response} response */
const isHtml = (response) => (response.headers.get('Content-Type') ?? '').startsWith('text/html');

/**
 * @param {URL} url
 * @param {Request} request
 * @param {CachePolicy | null} policy
 */
async function fetchPageFile(url, request, policy) {
  const file = atPages(url.pathname);
  // Contract checks, page dates and IndexNow ask for a fresh copy. Use the
  // Worker's clock so no visitor query value reaches the static origin.
  if (/^\?(?:contract=\d{13}|for=(?:[0-9a-f]{40}|indexnow))$/.test(url.search)) {
    file.search = `fresh=${Math.floor(Date.now() / 1000)}`;
  }
  /** @type {EdgeFetchInit} */
  const options = {
    redirect: 'manual',
    ...edgeKept(policy),
  };
  // Byte offsets into the Pages copy are wrong after the HTML lock is removed.
  const pagePath = url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  const headers = pagePath ? CACHE_VALIDATORS : PAGES_REQUEST_HEADERS;
  const response = await fetch(pagesRequest(file, request, headers), options);
  // Pages also resolves spellings such as /index%2ehtml.
  if (!pagePath && (response.status === 206 || response.status === 416) && isHtml(response)) {
    response.body?.cancel().catch(() => {});
    return fetch(pagesRequest(file, request, CACHE_VALIDATORS), options);
  }
  return response;
}

/**
 * A redirect GitHub Pages sent (`/services` → `/services/`) moved back onto the
 * public site, or null when it leaves the Pages project. GitHub names its own
 * address in Location; keep the visitor's query on the public URL.
 * @param {string | null} location
 * @param {string} [search]
 */
export function fromPages(location, search = '') {
  if (!location) return null;
  const to = new URL(location, atPages('/'));
  if (to.host !== PAGES_HOST) return null;
  if (to.pathname !== PAGES_PATH && !to.pathname.startsWith(`${PAGES_PATH}/`)) return null;
  return atOrigin(to.pathname.slice(PAGES_PATH.length) || '/', search).toString();
}

/**
 * The page a legacy URL moved to (including /x.html/index.html or //x.html/), or null.
 * @param {string} pathname
 */
export function legacyRedirect(pathname) {
  return LEGACY_REDIRECTS.get(pathname.replace(/\/{2,}/g, '/').replace(/\/(?:index\.html)?$/, '')) ?? null;
}

/**
 * q-value Accept gives a media type: the most specific matching range wins (RFC 9110 §12.5.1).
 * @param {string} accept
 * @param {string} type
 */
function quality(accept, type) {
  /** @type {Map<string, number>} */
  const ranges = new Map();
  for (const part of accept.toLowerCase().split(',')) {
    const [range, ...params] = part.split(';').map((x) => x.trim());
    const q = params.find((p) => p.startsWith('q='));
    ranges.set(range, q ? Number(q.slice(2)) || 0 : 1);
  }
  const [major] = type.split('/');
  return ranges.get(type) ?? ranges.get(`${major}/*`) ?? ranges.get('*/*') ?? 0;
}

/**
 * Whether Accept takes `type` and gives it a higher q-value than `over`.
 * @param {string | null | undefined} accept
 * @param {string} type
 * @param {string} over
 */
export function prefers(accept, type, over) {
  if (!accept) return false;
  const want = quality(accept, type);
  return want > 0 && want > quality(accept, over);
}

/**
 * The Markdown twin path for a page path, or null for file-like paths. Repeated slashes collapse
 * (`//services/` → `/services.md`): the twin is named in Content-Location, where `//services.md`
 * would read as another host.
 * @param {string} pathname
 */
export function twinPath(pathname) {
  const path = pathname.replace(/\/{2,}/g, '/');
  if (path === '/' || path === '/index.html') return '/index.md';
  const trimmed = path.replace(/\/$/, '');
  if ((trimmed.split('/').pop() ?? '').includes('.')) return null;
  return `${trimmed}.md`;
}

/**
 * An RFC 9457 problem answer.
 * @param {number} status
 * @param {string} title
 * @param {string} detail
 * @param {string} instance
 */
function problem(status, title, detail, instance) {
  return new Response(
    JSON.stringify({ type: 'about:blank', title, status, detail, instance, docs: `${ORIGIN}/developers/` }, null, 2) + '\n',
    { status, headers: { 'Content-Type': PROBLEM, 'Access-Control-Allow-Origin': '*', Vary: 'Accept' } }
  );
}

/** @param {string} pathname */
function markdownNotFound(pathname) {
  const body = `# Not found

There is no page at \`${pathname}\` on automancer.uk.

- [llms.txt](${ORIGIN}/llms.txt): a short guide to this site for agents
- [Sitemap](${ORIGIN}/sitemap-index.xml): every page
- [Developer docs](${ORIGIN}/developers/): the public JSON API and Markdown twins
`;
  return new Response(body, { status: 404, headers: { 'Content-Type': MARKDOWN, Vary: 'Accept' } });
}

/** @param {Response} response */
function withVary(response) {
  const out = new Response(response.body, response);
  const vary = out.headers.get('Vary');
  const tokens = (vary ?? '').split(',').map((t) => t.trim().toLowerCase());
  if (!tokens.includes('accept')) out.headers.set('Vary', vary ? `${vary}, Accept` : 'Accept');
  return out;
}

// Responses whose body is already Brotli (encodeBody: 'manual'). A copy made with
// `new Response(body, response)` would lose that, and the runtime would compress
// the compressed bytes again, so these are only ever changed in place.
/** @type {WeakSet<Response>} */
const ENCODED = new WeakSet();

/**
 * A response whose body is already encoded (`Content-Encoding` br or dcz): the runtime sends its
 * bytes as they are, and secured() changes it in place (ENCODED).
 * @param {BodyInit | null} body
 * @param {ResponseInit} init
 */
function encodedResponse(body, init) {
  const out = new Response(body, /** @type {EdgeResponseInit} */ ({ ...init, encodeBody: 'manual' }));
  ENCODED.add(out);
  return out;
}

/**
 * A mutable copy of a response with SECURITY_HEADERS set on it.
 * @param {Response} response
 */
function secured(response) {
  const out = ENCODED.has(response) ? response : new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) out.headers.set(name, value);
  for (const name of REPORTING_HEADERS) out.headers.delete(name);
  if (XML_CONTENT_TYPE.test(out.headers.get('Content-Type') ?? '')) {
    out.headers.set('Content-Security-Policy', XML_DOCUMENT_CSP);
  }
  return out;
}

/**
 * An HTML body stream with the first OFFSITE_LOCK in its <head> taken out, as it
 * streams: nothing waits for the whole page. Bodies without one pass through
 * unchanged, so a Worker deployed before the build that adds the lock is safe.
 * @param {ReadableStream<BufferSource>} body
 */
export function unlocked(body) {
  const keep = OFFSITE_LOCK.length - 1;
  let carry = '';
  let searching = true;
  return body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new TransformStream(/** @type {Transformer<string, string>} */ ({
      transform(chunk, controller) {
        if (!searching) return controller.enqueue(chunk);
        const text = carry + chunk;
        carry = '';
        const at = text.indexOf(OFFSITE_LOCK);
        const headEnd = text.indexOf('</head>');
        if (at !== -1 && (headEnd === -1 || at < headEnd)) {
          searching = false;
          return controller.enqueue(text.slice(0, at) + text.slice(at + OFFSITE_LOCK.length));
        }
        if (headEnd !== -1) {
          searching = false;
          return controller.enqueue(text);
        }
        // Hold back what could be the start of a lock split across two chunks.
        const cut = Math.max(0, text.length - keep);
        carry = text.slice(cut);
        if (cut) controller.enqueue(text.slice(0, cut));
      },
      flush(controller) {
        if (carry) controller.enqueue(carry);
      },
    })))
    .pipeThrough(new TextEncoderStream());
}

/**
 * Read the early head to get the current font URL, then replay those bytes and stream the rest.
 * The HTML preload still works if the link is absent or farther into the page.
 * @param {ReadableStream<Uint8Array>} body
 * @param {Response} response
 */
async function withDisplayFontPreload(body, response) {
  const reader = body.getReader();
  const { chunks, done, href } = await displayFont(reader);
  const replay = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (done) controller.close();
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  const out = new Response(replay, response);
  if (href) out.headers.append('Link', fontLink(href));
  return out;
}

/** The Link header every HTML page gets: discovery links, and the home page's Markdown twin. */
const pageLinks = (/** @type {string} */ pathname) => PAGE_LINKS + (pathname === '/' ? ', </index.md>; rel="alternate"; type="text/markdown"' : '');
const fontLink = (/** @type {string} */ href) => `<${href}>; rel=preload; as=font; type="font/woff2"; crossorigin`;

/**
 * The display font preload in the early head of an HTML stream, with the chunks read to find it.
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader
 */
async function displayFont(reader) {
  const decoder = new TextDecoder();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let remaining = PRELOAD_SCAN_BYTES;
  let prefix = '';
  /** @type {string | undefined} */
  let href;
  let done = false;
  while (remaining > 0) {
    const next = await reader.read();
    if (next.done) {
      done = true;
      break;
    }
    chunks.push(next.value);
    const bytes = next.value.subarray(0, remaining);
    remaining -= bytes.length;
    prefix += decoder.decode(bytes, { stream: true });
    const head = prefix.split(/<\/head>|<body[ >]/, 1)[0];
    href = DISPLAY_FONT_PRELOAD.exec(head)?.[1];
    if (href || head.length < prefix.length) break;
  }
  return { chunks, done, href };
}

/**
 * The build's Brotli copy of the file at `pathname` (or, with `coding` dcz, its copy compressed
 * against the dictionary, file.path naming it), ready to send (BROTLI_TYPES), or null to serve the
 * file as before: the copy is missing (a page that does not exist, or a build from before t24283)
 * or Pages answered anything but 200 or 304. A page's display font preload cannot be read from
 * Brotli here (Workers decompress only gzip and deflate), so for an HTML GET the page itself is
 * fetched alongside and only its early head read, as withDisplayFontPreload does.
 * @param {Request} request
 * @param {string} pathname
 * @param {BuiltFile} file
 * @param {CachePolicy | null} policy
 * @param {'br' | 'dcz'} [coding]
 */
async function brotliCopy(request, pathname, file, policy, coding = 'br') {
  const html = file.type.startsWith('text/html');
  const [res, page] = await Promise.all([
    fetch(pagesRequest(atPages(file.path), request), {
      redirect: 'manual',
      ...edgeKept(policy),
    }),
    html && request.method === 'GET' ? fetch(atPages(pathname)).catch(() => null) : null,
  ]);
  let href;
  if (page?.ok && page.body && res.status === 200) {
    const reader = page.body.getReader();
    href = (await displayFont(reader)).href;
    reader.cancel().catch(() => {});
  } else {
    page?.body?.cancel().catch(() => {});
  }
  if (res.status !== 200 && res.status !== 304) {
    res.body?.cancel().catch(() => {});
    return null;
  }
  const headers = new Headers(res.headers);
  headers.set('Content-Type', file.type);
  headers.set('Content-Encoding', coding);
  if (html) headers.set('Accept-Ranges', 'none');
  // Caches keep one copy per encoding; Pages already names Accept-Encoding, withVary adds Accept.
  const vary = (headers.get('Vary') ?? '').split(',').map((t) => t.trim().toLowerCase());
  if (!vary.includes('accept-encoding')) headers.set('Vary', headers.get('Vary') ? `${headers.get('Vary')}, Accept-Encoding` : 'Accept-Encoding');
  if (!vary.includes('accept')) headers.set('Vary', `${headers.get('Vary')}, Accept`);
  // A dictionary-compressed copy is only for a browser holding that dictionary (RFC 9842 section 6.2).
  if (coding === 'dcz') headers.set('Vary', `${headers.get('Vary')}, Available-Dictionary`);
  if (policy) {
    headers.set('Cache-Control', policy.browser);
    headers.delete('Expires');
  }
  // Without no-transform Cloudflare's edge decodes an HTML response for its zone HTML features
  // (Automatic HTTPS Rewrites, Server-Side Excludes and Replace Insecure JS are on for
  // automancer.uk) and compresses it again at its own level: the probe sent 18,282 B for a
  // 15,362 B copy. Those features change nothing in this site's pages (the live /releases/
  // was byte-identical to the built file without its lock, 22 Nov 2026), so skipping them
  // changes no words. Only these Brotli responses carry it; every other one is compressed as before.
  headers.set('Cache-Control', headers.has('Cache-Control') ? `${headers.get('Cache-Control')}, no-transform` : 'no-transform');
  if (html && res.status === 200) headers.set('Link', pageLinks(pathname) + (href ? `, ${fontLink(href)}` : ''));
  return encodedResponse(res.status === 304 ? null : res.body, { status: res.status, headers });
}

/**
 * The page's copy compressed against the release's dictionary (`<page>.dcz`, made by the build
 * beside its `.br`), with the hash of the dictionary it was made with, read from its first bytes
 * and kept in the body. Null when Pages has no such copy or it is not a `dcz` body.
 * @param {Request} request
 * @param {string} pathname
 * @param {BuiltFile} file
 * @param {CachePolicy | null} policy
 * @returns {Promise<{ dictionary: string, response: Response & { body: ReadableStream<Uint8Array> } } | null>}
 */
async function dictionaryCopy(request, pathname, file, policy) {
  const copy = await brotliCopy(request, pathname, { path: file.path.replace(/\.br$/, '.dcz'), type: file.type }, policy, 'dcz');
  if (!copy?.body || copy.status !== 200) {
    copy?.body?.cancel().catch(() => {});
    return null;
  }
  const reader = copy.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  while (size < DCZ_HEADER_BYTES) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(next.value);
    size += next.value.length;
  }
  const head = new Uint8Array(size);
  chunks.reduce((at, chunk) => (head.set(chunk, at), at + chunk.length), 0);
  const dictionary = dczDictionary(head);
  if (!dictionary) {
    reader.cancel().catch(() => {});
    return null;
  }
  /** @type {ReadableStream<Uint8Array>} */
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(head);
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  // Made with a stream, so its body is never null.
  const response = /** @type {Response & { body: ReadableStream<Uint8Array> }} */ (encodedResponse(body, { status: 200, headers: copy.headers }));
  return { dictionary, response };
}

// Pages kept at the edge (t25774). GitHub Pages' own cache (Fastly) keeps a file
// ten minutes at most and, for a site as quiet as this one, mostly not at all:
// asked for a page minutes after the Worker last fetched it, it answered MISS
// and went back to GitHub. Cloudflare kept nothing either, since a page carries
// no edge lifetime (cachePolicy). So a visitor's first page waited for GitHub
// before its first byte: a median of 169 ms after TLS from London and 182 ms
// from Vienna across the 32 sitemap pages, up to 540 ms, where a copy already at
// the edge answers in 20-60 ms (ops/perf/edge-wait.sh, docs/PERFORMANCE.md).
//
// So a page asked for as Brotli by GET is kept in this data centre's cache (the
// Workers Cache API) and served from it at once. Every time one is served, the
// Worker fetches the page from Pages again once the visitor has their answer
// (ctx.waitUntil) and keeps that copy instead. A copy kept longer than
// PAGE_CACHE_SECONDS is never served, and a hard reload (`Cache-Control:
// no-cache`) waits for Pages, as every request did before. Only pages are kept:
// Markdown twins, the API and the feeds are read by machines, and the build
// reads /api/pages.json from production (src/integrations/page-dates.ts), so
// those always come from Pages. Each answer says which way it came in
// PAGE_CACHE_HEADER: hit, miss (fetched and kept), reload or release (below).
//
// Kept copies and releases (t26545). That refresh alone left a page as it was
// until someone viewed it, so after a release a quiet page kept its old words
// for days: on 25 Nov 2026 all 32 pages read from Vienna were copies from up to
// six releases before, /privacy/ among them, while the twins and the API (never
// kept) were already new. GitHub Pages dates every file of a release with the
// same Last-Modified, the moment the release was published, and a kept copy
// carries the page's own headers. So the Worker keeps the newest release it has
// fetched a page from in this data centre (RELEASE_KEY), and a kept copy
// dated before it is not served: the page is fetched from Pages and waited for,
// as on a miss (`release`). The first view at a data centre after a release can
// still get the copy kept before it, and teaches the Worker the new release;
// every page viewed there after that is the new release's.
export const PAGE_CACHE_HEADER = 'X-Edge-Cache';
export const PAGE_CACHE_SECONDS = 7 * 24 * 60 * 60;
// The address a page is kept under. No visitor's request reaches the cache under
// it: the Worker answers every request on the route before any cache does.
// Every key starts with KEPT_PREFIX. Copies kept before t33984 carry no KEPT_TAG, so the purge
// on a release cannot reach them: the prefix moved with the tag, and they are never read again.
const KEPT_PREFIX = '/.edge-cache/v2';
const PAGE_CACHE_PATH = `${KEPT_PREFIX}/page`;
// What the kept copy holds besides the Brotli bytes: the page's own headers, and when it was kept.
const KEPT_HEADERS = 'X-Edge-Page-Headers';
const KEPT_AT = 'X-Edge-Kept-At';
const KEPT_DICTIONARY = 'X-Edge-Kept-Dictionary';
// The newest release this data centre has fetched a page from, as Pages dated it (milliseconds).
const RELEASE_KEY = `${KEPT_PREFIX}/release`;
const KEPT_RELEASE = 'X-Edge-Release';
// Per-response headers that are not true of a copy served later.
const NOT_KEPT = new Set(['date', 'age', 'expires']);

/**
 * The cache key a page is kept under, by path alone: Pages serves a page whatever the query. Its
 * copy compressed against the compression dictionary is kept apart (`coding` dcz).
 * @param {string} pathname
 * @param {string} [coding]
 */
export const pageCacheKey = (pathname, coding = 'br') =>
  new Request(atOrigin(`${PAGE_CACHE_PATH}${coding === 'br' ? '' : `-${coding}`}${pathname}`));

/**
 * Whether an If-None-Match header names `etag` (weak comparison, RFC 9110 13.1.2).
 * @param {string | null} ifNoneMatch
 * @param {string | null} etag
 */
export function namesTag(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const strip = (/** @type {string} */ tag) => tag.trim().replace(/^W\//, '');
  return ifNoneMatch.split(',').some((tag) => tag.trim() === '*' || strip(tag) === strip(etag));
}

/**
 * The page at `pathname` for a browser that takes Brotli, from this data centre's cache when it
 * holds one (PAGE_CACHE_HEADER), or null to serve the file as before. Without the Cache API or a
 * context to finish work in (ops/edge/local.mjs, the tests), it is brotliCopy() unchanged, or the
 * dictionary copy when the browser holds the dictionary it was made with.
 *
 * `dictionary` is the hash of the compression dictionary the browser holds (availableDictionary),
 * or null. Its copy of the page is kept beside the Brotli one, with the hash it was made with: a
 * kept copy for that hash is served at once. Otherwise a kept Brotli copy is served at once and
 * the dictionary copy kept for next time, since waiting for GitHub (a median 160 ms from London)
 * costs more than the 12 KB the dictionary saves on most connections. With neither kept, the page
 * is fetched once either way, so the dictionary copy is fetched first and sent when it matches.
 * @param {Request} request
 * @param {string} pathname
 * @param {BuiltFile} file
 * @param {CachePolicy | null} policy
 * @param {Context | undefined} ctx
 * @param {string | null} [dictionary]
 * @returns {Promise<Response | null>}
 */
async function keptPage(request, pathname, file, policy, ctx, dictionary = null) {
  const local = /** @type {EdgeCaches | undefined} */ (globalThis.caches)?.default;
  if (!local || typeof ctx?.waitUntil !== 'function') {
    const copy = dictionary ? await dictionaryCopy(request, pathname, file, policy) : null;
    if (copy?.dictionary === dictionary) return copy.response;
    copy?.response.body?.cancel().catch(() => {});
    return brotliCopy(request, pathname, file, policy);
  }
  const cache = workersStore(local);
  const key = pageCacheKey(pathname);
  const dczKey = pageCacheKey(pathname, 'dcz');
  const reload = /no-cache/i.test(`${request.headers.get('Cache-Control') ?? ''},${request.headers.get('Pragma') ?? ''}`);
  // Read alongside the first copy, so a hit waits for one cache read as before.
  const [release, firstKept] = await Promise.all([
    reload ? 0 : knownRelease(cache),
    reload ? null : cache.get(dictionary ? dczKey : key).catch(() => null),
  ]);
  // Teach this data centre the release of a page just fetched from Pages, when it is newer, and
  // then keep every other page of that release here too (warmRelease, t26986). Once per view: the
  // Brotli and dictionary copies can both teach it. A hard reload reads no release, so it teaches
  // without warming (the release's own reload pass, edge-wait.sh --reload, sends one per page).
  // `coding` is the copy whose headers taught it, which warming need not fetch again.
  /** @type {Promise<void> | null} */
  let warming = null;
  /** @type {Learn} */
  const learn = (headers, coding = 'br') => noteRelease(cache, headers, release).then((at) => {
    if (at && !reload && !warming) warming = warmRelease(cache, at, { path: pathname, coding }).catch(() => {});
    return warming;
  });
  const keepDcz = () => ctx.waitUntil(keepDictionaryPage(cache, dczKey, pathname, file, policy, learn).catch(() => {}));
  // A kept copy is served only while no newer release has been seen here.
  let behind = false;
  /**
   * The kept copy's own headers and body, or null when it may not be served.
   * @param {Response | null | undefined} kept
   */
  const usable = (kept) => {
    const headers = kept && keptHeaders(kept);
    const body = kept?.body;
    if (!headers || !body) return null;
    const [state] = initialTransition(pageMachine, { type: 'read', release, dated: releaseOf(headers) });
    if (state.matches('stale')) {
      behind = true;
      return null;
    }
    return { headers, body };
  };
  if (dictionary && firstKept) {
    const copy = usable(firstKept);
    if (copy && firstKept.headers.get(KEPT_DICTIONARY) === dictionary) {
      keepDcz();
      return pageAnswer(request, copy.headers, copy.body, 'hit');
    }
    firstKept.body?.cancel().catch(() => {});
  }
  const kept = reload ? null : dictionary ? await cache.get(key).catch(() => null) : firstKept;
  if (kept) {
    const copy = usable(kept);
    if (copy) {
      ctx.waitUntil(keepPage(cache, key, pathname, file, policy, learn).catch(() => {}));
      if (dictionary) keepDcz();
      return pageAnswer(request, copy.headers, copy.body, 'hit');
    }
    kept.body?.cancel().catch(() => {});
  }
  const state = reload ? 'reload' : behind ? 'release' : 'miss';
  if (dictionary) {
    const copy = await dictionaryCopy(new Request(atOrigin(pathname)), pathname, file, policy);
    if (copy) {
      const [visitor, keep] = copy.response.body.tee();
      ctx.waitUntil(putPage(cache, dczKey, copy.response.headers, keep, copy.dictionary).catch(() => {}));
      ctx.waitUntil(learn(copy.response.headers, 'dcz').catch(() => {}));
      if (copy.dictionary === dictionary) return pageAnswer(request, [...copy.response.headers], visitor, state);
      visitor.cancel().catch(() => {});
    }
  }
  const fresh = await brotliCopy(new Request(atOrigin(pathname)), pathname, file, policy);
  if (!fresh?.body || fresh.status !== 200) {
    fresh?.body?.cancel().catch(() => {});
    ctx.waitUntil(cache.drop(key).catch(() => {}));
    return null;
  }
  const [visitor, keep] = fresh.body.tee();
  ctx.waitUntil(putPage(cache, key, fresh.headers, keep).catch(() => {}));
  ctx.waitUntil(learn(fresh.headers).catch(() => {}));
  return pageAnswer(request, [...fresh.headers], visitor, state);
}

// GitHub Pages does not date every file of a release the same second: the release published at
// 18:55 UTC on 26 Nov 2026 dated its files 18:55:15 or 18:55:16, and the same file could carry
// either, depending on which GitHub server answered. Comparing to the millisecond, a page kept at
// :15 counted as behind a release learned at :16, so it was fetched from Pages and waited for on
// every view (`release`) where it should have been a hit (t26986). Releases are serialized and each
// takes minutes (deploy.yml, concurrency group `pages`), so dates closer than RELEASE_SPREAD_MS
// are the same release.
/**
 * When Pages published the release a page's headers come from (its Last-Modified, ms), or NaN.
 * @param {Headers | HeaderList} headers
 */
function releaseOf(headers) {
  const list = Array.isArray(headers) ? headers : [...headers];
  const found = list.find(([name]) => name.toLowerCase() === 'last-modified');
  return found ? Date.parse(found[1]) : NaN;
}

/**
 * The newest release this data centre has fetched a page from (RELEASE_KEY), or 0 when none is kept.
 * @param {import('./store.ts').KeptPages} cache
 */
async function knownRelease(cache) {
  const kept = await cache.get(new Request(atOrigin(RELEASE_KEY))).catch(() => null);
  kept?.body?.cancel().catch(() => {});
  const at = Number(kept?.headers.get(KEPT_RELEASE));
  return Number.isFinite(at) && at > 0 ? at : 0;
}

/**
 * Keep the release `headers` were published in as this data centre's newest, when it is newer than
 * `known`. Resolves to that release (ms) when it was newer, or 0.
 * @param {import('./store.ts').KeptPages} cache
 * @param {Headers | HeaderList} headers
 * @param {number} known
 */
async function noteRelease(cache, headers, known) {
  const at = releaseOf(headers);
  if (!newerRelease(at, known)) return 0;
  await cache.put(new Request(atOrigin(RELEASE_KEY)), releaseMark(at));
  return at;
}

const releaseMark = (/** @type {number} */ at) => new Response('', {
  headers: { 'Cache-Control': `max-age=${PAGE_CACHE_SECONDS}`, [KEPT_RELEASE]: String(at) },
});

// Every page of a release kept at once (t26986). Kept copies alone left the first view of each
// page at a data centre after every release waiting for GitHub: on 26 Nov 2026, 97 minutes after a
// release, 26 of the 32 sitemap pages read from London were `release` (a median 198 ms after TLS,
// against 49 ms for a kept copy), and this site releases several times a day. So when a view
// teaches a data centre a newer release (or the first one it has seen), the Worker fetches every
// page in the sitemap from Pages after answering and keeps it there, as keepPage() does after a
// hit: the visitor's next page, and anyone's after them, is answered from the edge. The view that
// teaches the release still waits for GitHub, once per release per data centre.
//
// Both copies of each page are kept: Brotli, and the copy compressed against the release's
// dictionary (keepDictionaryPage). Warming kept Brotli alone at first, and a kept Brotli copy is
// served at once to a browser holding the dictionary too, so on a site this quiet nearly every
// Chromium view got Brotli: on 27 Nov 2026 a five-page Chromium visit offered the dictionary on
// all four later pages and got Brotli on all four (t27582). Keeping the dictionary copy too sends
// those pages at about a third of the size.
//
// Cost: up to WARM_PAGES pages fetched from Pages (four requests each, two per copy, as keepPage
// and keepDictionaryPage make) once per release at each data centre a visitor reaches, three
// pages at a time and one copy after the other, so that their requests stay within the six
// connections a Worker may hold open; the 32 pages take a few seconds, well inside the 30 s a
// Worker may run after answering. WARM_KEY records the release warmed, so views at the same data
// centre do not repeat it (two views a few milliseconds apart can).
const WARM_KEY = `${KEPT_PREFIX}/warmed`;
export const WARM_PAGES = 100;
const WARM_AT_ONCE = 3;
const SITEMAP_INDEX = '/sitemap-index.xml';

/**
 * Fetch and keep both copies of every sitemap page in this data centre, once per release `at`,
 * but the copy `skip` names (the view that taught the release fetched it already).
 * @param {import('./store.ts').KeptPages} cache
 * @param {number} at
 * @param {{ path: string, coding: string }} skip
 */
async function warmRelease(cache, at, skip) {
  const done = await cache.get(new Request(atOrigin(WARM_KEY))).catch(() => null);
  done?.body?.cancel().catch(() => {});
  if (!newerRelease(at, Number(done?.headers.get(KEPT_RELEASE)) || 0)) return;
  await cache.put(new Request(atOrigin(WARM_KEY)), releaseMark(at));
  const queue = await sitemapPages();
  const keepNext = async () => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const file = brotliFile(path);
      if (!file?.type.startsWith('text/html')) continue;
      const policy = cachePolicy(path, '');
      for (const coding of ['br', 'dcz']) {
        if (path === skip.path && coding === skip.coding) continue;
        const keep = coding === 'dcz' ? keepDictionaryPage : keepPage;
        await keep(cache, pageCacheKey(path, coding), path, file, policy, async () => 0).catch(() => {});
      }
    }
  };
  await Promise.all(Array.from({ length: WARM_AT_ONCE }, keepNext));
}

/** The paths of the pages the sitemap on Pages lists on this site (WARM_PAGES at most), or none. */
export async function sitemapPages() {
  const locs = async (/** @type {string} */ path) => {
    const res = await fetch(atPages(path)).catch(() => null);
    if (!res?.ok) {
      res?.body?.cancel().catch(() => {});
      return [];
    }
    /** @type {string[]} */
    const paths = [];
    for (const [, loc] of (await res.text()).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      let url = null;
      try {
        url = new URL(loc);
      } catch {}
      if (url?.origin === ORIGIN && !url.search && !url.pathname.includes('//')) paths.push(url.pathname);
    }
    return paths;
  };
  const sitemaps = (await locs(SITEMAP_INDEX)).filter((path) => path.endsWith('.xml')).slice(0, 4);
  /** @type {Set<string>} */
  const pages = new Set();
  for (const sitemap of sitemaps) for (const path of await locs(sitemap)) pages.add(path);
  return [...pages].slice(0, WARM_PAGES);
}

/**
 * The page's own headers from a kept copy, or null when the copy is too old or unreadable.
 * @param {Response} kept
 * @returns {HeaderList | null}
 */
function keptHeaders(kept) {
  const at = Number(kept.headers.get(KEPT_AT));
  if (!(Date.now() - at < PAGE_CACHE_SECONDS * 1000)) return null;
  const headers = Option.getOrNull(storedHeaders(kept.headers.get(KEPT_HEADERS)));
  return headers?.map(([name, value]) => [name, value]) ?? null;
}

/**
 * Fetch the page from Pages again and keep it; a page Pages no longer has is dropped.
 * @param {import('./store.ts').KeptPages} cache
 * @param {Request} key
 * @param {string} pathname
 * @param {BuiltFile} file
 * @param {CachePolicy | null} policy
 * @param {Learn} learn
 */
async function keepPage(cache, key, pathname, file, policy, learn) {
  const fresh = await brotliCopy(new Request(atOrigin(pathname)), pathname, file, policy);
  if (!fresh?.body || fresh.status !== 200) {
    fresh?.body?.cancel().catch(() => {});
    return cache.drop(key);
  }
  return Promise.all([putPage(cache, key, fresh.headers, fresh.body), learn(fresh.headers)]);
}

/**
 * Fetch the page's dictionary copy from Pages again and keep it with its hash; drop it when Pages has none.
 * @param {import('./store.ts').KeptPages} cache
 * @param {Request} key
 * @param {string} pathname
 * @param {BuiltFile} file
 * @param {CachePolicy | null} policy
 * @param {Learn} learn
 */
async function keepDictionaryPage(cache, key, pathname, file, policy, learn) {
  const copy = await dictionaryCopy(new Request(atOrigin(pathname)), pathname, file, policy);
  if (!copy) return cache.drop(key);
  return Promise.all([putPage(cache, key, copy.response.headers, copy.response.body, copy.dictionary), learn(copy.response.headers, 'dcz')]);
}

// Kept as plain bytes with no Content-Encoding, as Pages serves the .br file, so the cache hands
// back exactly the bytes it was given; the page's headers ride along and are restored on the way
// out, and a dictionary copy carries the hash of the dictionary it was made with.
/**
 * @param {import('./store.ts').KeptPages} cache
 * @param {Request} key
 * @param {Headers} headers
 * @param {ReadableStream<Uint8Array>} body
 * @param {string | null} [dictionary]
 */
function putPage(cache, key, headers, body, dictionary = null) {
  const own = [...headers].filter(([name]) => !NOT_KEPT.has(name.toLowerCase()));
  return cache.put(key, new Response(body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': `max-age=${PAGE_CACHE_SECONDS}`,
      [KEPT_HEADERS]: JSON.stringify(own),
      [KEPT_AT]: String(Date.now()),
      ...(dictionary && { [KEPT_DICTIONARY]: dictionary }),
    },
  }));
}

/**
 * A page's Brotli bytes as the visitor's request needs them: 200, or 304 when they hold this copy.
 * @param {Request} request
 * @param {HeaderList} headerList
 * @param {ReadableStream<Uint8Array>} body
 * @param {'hit' | 'miss' | 'reload' | 'release'} state
 */
function pageAnswer(request, headerList, body, state) {
  const headers = new Headers(headerList);
  for (const name of NOT_KEPT) headers.delete(name);
  headers.set('Date', new Date().toUTCString());
  headers.set(PAGE_CACHE_HEADER, state);
  if (namesTag(request.headers.get('If-None-Match'), headers.get('ETag'))) {
    body.cancel().catch(() => {});
    headers.delete('Content-Length');
    return encodedResponse(null, { status: 304, headers });
  }
  return encodedResponse(body, { status: 200, headers });
}

// The contact form's security check, on a host of its own (t27305). Cloudflare's Turnstile script
// used to run in the /contact/ page itself, where it could read every field a visitor fills in and
// send the page anywhere. It now runs only in this one-page frame on CHECK_HOST, another origin, so
// the browser keeps it out of the form: it sees the frame and nothing else, and the sandbox the
// form puts on the frame stops it from navigating the page. The frame tells the form only that the
// check loaded, failed or expired, and the token it issued, and only through postMessage to
// CHECK_PARENT. The form asks it to draw the widget ('render') and to clear a spent token
// ('reset'). Turnstile's widget hostname, automancer.uk, covers its subdomains, so the same site
// key issues tokens here; the intake checks the token, not the host it was issued on.
// CHECK_HOST has no other page: everything else is a 404 and only GET and HEAD exist. It needs
// a proxied DNS record and a route to this Worker (docs/DEPLOYMENT.md, The security check).
export const CHECK_HOST = 'check.automancer.uk';
// Who may frame the check and receive its token. env.CHECK_PARENT replaces it only where a
// copy of the site is served from another origin (the journey's local copy); production has none.
export const CHECK_PARENT = ORIGIN;
// The public site key of the widget "automancer.uk lead form" (src/config/site.ts says the same).
export const CHECK_SITE_KEY = '0x4AAAAAAFillry1PYXs0p-E';
export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
const CHECK_STYLE = 'html,body{margin:0;background:transparent;overflow:hidden}';
// Runs before api.js. Its source is hashed into the frame's policy, so it carries no per-request
// value: the parent's origin and the site key are read from <html>.
const CHECK_HTML_PARENT = /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/;
/** @type {Promise<string[]> | null} */
let checkHashes = null;

/** @param {string} text */
async function sha256Source(text) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ENCODE.encode(text)));
  return `'sha256-${btoa(String.fromCharCode(...digest))}'`;
}

/**
 * The Content-Security-Policy of the security check frame, for a parent at `parent`.
 * @param {string} parent
 */
export async function checkPolicy(parent) {
  checkHashes ??= Promise.all([sha256Source(CHECK_SCRIPT), sha256Source(CHECK_STYLE)]);
  const [script, style] = await checkHashes;
  return [
    "default-src 'none'",
    `script-src ${script} ${TURNSTILE_SCRIPT}`,
    `frame-src ${new URL(TURNSTILE_SCRIPT).origin}`,
    `style-src ${style}`,
    // Turnstile sizes its own frame with a style attribute.
    "style-src-attr 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${parent}`,
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join('; ');
}

/**
 * The answer on CHECK_HOST: the security check frame at `/`, and nothing else.
 * @param {Request} request
 * @param {Env} [env]
 */
function checkFrame(request, env) {
  const url = new URL(request.url);
  const asked = env?.CHECK_PARENT;
  const parent = asked && CHECK_HTML_PARENT.test(asked) ? asked : CHECK_PARENT;
  const headers = new Headers({
    'Strict-Transport-Security': SECURITY_HEADERS['Strict-Transport-Security'],
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': SECURITY_HEADERS['Referrer-Policy'],
    'Permissions-Policy': CHECK_PERMISSIONS,
    'Origin-Agent-Cluster': '?1',
    'X-Robots-Tag': 'noindex',
    'Cache-Control': 'no-cache',
  });
  return frameLifecycle(request, Effect.promise(async () => {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Content-Security-Policy', await checkPolicy(parent));
    const body =
      `<!doctype html><html lang="en" data-parent="${parent}" data-sitekey="${CHECK_SITE_KEY}">` +
      '<meta charset="utf-8"><meta name="color-scheme" content="dark"><title>Security check</title>' +
      `<style>${CHECK_STYLE}</style><div id="check"></div><script>${CHECK_SCRIPT}</script>` +
      `<script async src="${TURNSTILE_SCRIPT}?render=explicit&amp;onload=onTurnstileLoad"></script></html>`;
    return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers });
  }), () => {
    if (url.protocol === 'http:') {
      url.protocol = 'https:';
      headers.set('Location', url.toString());
      return new Response(null, { status: 301, headers });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      headers.set('Allow', 'GET, HEAD');
      headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      return new Response(null, { status: 405, headers });
    }
    headers.set('Content-Type', 'text/plain; charset=utf-8');
    headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    return new Response(request.method === 'HEAD' ? null : 'Not found\n', { status: 404, headers });
  });
}

/** @param {Request} request @param {Env} [env] */
export function securityCheck(request, env) {
  return Effect.runPromise(checkFrame(request, env));
}

// The MTA-STS policy of automancer.uk (RFC 8461, t29449). automancer.uk is also the business's
// mail domain, and every enquiry from the contact form reaches waseem@automancer.uk by email
// (automancer-api sends it through Resend). SMTP between mail servers encrypts only if both sides
// offer it, and nothing checks the certificate, so a network in the path could strip STARTTLS or
// present its own certificate and read or change the mail. A sending server that honours MTA-STS
// (Gmail, Microsoft 365 and others) reads this policy and must then reach only the listed MX hosts,
// over TLS with a valid certificate for that host. Mail servers find the policy through the TXT
// record _mta-sts.automancer.uk, whose id must change whenever this text does: mtaStsId() derives
// it from the text, so a release whose policy and DNS id disagree fails check_mail_tls in
// ops/verify-production.sh. MTA_STS_HOST needs a proxied DNS record and a route to this Worker,
// like CHECK_HOST (docs/DEPLOYMENT.md, Mail to automancer.uk must use TLS).
//
// mode is enforce since 10 Dec 2026 (t34473): a sender that honours MTA-STS delivers only to a
// listed MX over TLS with a valid certificate for its name, and otherwise holds the mail and
// retries; it never falls back to plain text. Testing ran from 30 Nov: every TLS report (Microsoft,
// 1 and 3 Dec) counted only successful sessions and no failure, and every MX offered TLS 1.3 with a
// valid certificate for its name on 30 Nov and again on 10 Dec. Reports still go to the TLS-RPT
// address (_smtp._tls.automancer.uk), now naming any delivery the policy held back. max_age stays a
// week for the first weeks of enforce, so a mistake leaves senders' caches within days; a new id
// reaches them sooner. The mx lines are Google Workspace's MX hosts, and smtp.google.com, which
// Google now gives new domains, so a move to it cannot stop mail. Change them with the MX records,
// before the MX records change (docs/DEPLOYMENT.md, Mail to automancer.uk must use TLS).
export const MTA_STS_HOST = 'mta-sts.automancer.uk';
export const MTA_STS_PATH = '/.well-known/mta-sts.txt';
export const MTA_STS_POLICY = [
  'version: STSv1',
  'mode: enforce',
  'mx: aspmx.l.google.com',
  'mx: *.aspmx.l.google.com',
  'mx: smtp.google.com',
  'max_age: 604800',
].map((line) => `${line}\r\n`).join('');

/**
 * The TXT record id for MTA_STS_POLICY: the first 32 hex digits of its SHA-256 (RFC 8461 allows 1-32 letters or digits).
 * @param {string} [policy]
 */
export async function mtaStsId(policy = MTA_STS_POLICY) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ENCODE.encode(policy)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/**
 * The answer on MTA_STS_HOST: the policy at MTA_STS_PATH, and nothing else.
 * @param {Request} request
 */
export function mtaStsPolicy(request) {
  const url = new URL(request.url);
  const headers = new Headers({
    'Strict-Transport-Security': SECURITY_HEADERS['Strict-Transport-Security'],
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': SECURITY_HEADERS['Referrer-Policy'],
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Robots-Tag': 'noindex',
    // Senders must not use HTTP caching for the policy (RFC 8461 section 3.3); they keep it for
    // max_age themselves. no-cache also keeps any proxy from answering with an older text.
    'Cache-Control': 'no-cache',
    'Content-Type': 'text/plain; charset=utf-8',
  });
  if (url.protocol === 'http:') {
    url.protocol = 'https:';
    headers.set('Location', url.toString());
    headers.delete('Content-Type');
    return new Response(null, { status: 301, headers });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('Allow', 'GET, HEAD');
    return new Response(null, { status: 405, headers });
  }
  // Senders never follow a redirect for the policy, so it is answered at its exact path only.
  if (url.pathname !== MTA_STS_PATH) {
    return new Response(request.method === 'HEAD' ? null : 'Not found\n', { status: 404, headers });
  }
  return new Response(request.method === 'HEAD' ? null : MTA_STS_POLICY, { status: 200, headers });
}

// Defaults are stateless. Secrets, requests and cache operations stay scoped
// to this invocation. Tests can replace a service without changing fetch.
const Pages = Services.Reference('site/Pages', { defaultValue: () => ({ file: fetchPageFile, request: pagesRequest }) });
const Compression = Services.Reference('site/Compression', { defaultValue: () => brotliCopy });
const Kept = Services.Reference('site/Kept', { defaultValue: () => ({ page: keptPage, release: releaseHook }) });
const Reports = Services.Reference('site/Reports', { defaultValue: () => errorReport });
const Frame = Services.Reference('site/Frame', { defaultValue: () => checkFrame });
const Mail = Services.Reference('site/Mail', { defaultValue: () => mtaStsPolicy });
const Site = Services.Reference('site/Router', { defaultValue: () => respond });

/** @param {BadOrigin | PagesUnavailable | InvalidReleaseToken | UnauthorizedWorkflow | PurgeNotConfigured | PurgeFailed} error
 * @param {string} path */
function refusal(error, path) {
  switch (error._tag) {
    case 'BadOrigin': return problem(502, 'Upstream error', 'The static host sent this request somewhere else. Try again shortly.', path);
    case 'PagesUnavailable': return problem(502, 'Upstream error', 'The static host could not be reached. Try again shortly.', path);
    case 'InvalidReleaseToken': {
      const res = problem(401, 'Unauthorized', `Send a GitHub Actions identity token minted for ${RELEASE_AUDIENCE}.`, RELEASE_HOOK);
      res.headers.set('WWW-Authenticate', 'Bearer');
      return res;
    }
    case 'UnauthorizedWorkflow':
      return problem(403, 'Forbidden', `Only ${RELEASE_WORKFLOWS.join(' and ')} clear the pages kept at the edge.`, RELEASE_HOOK);
    case 'PurgeNotConfigured':
      return problem(503, 'Service Unavailable', 'Clearing kept pages is not set up on this edge. Nothing was cleared.', RELEASE_HOOK);
    case 'PurgeFailed': return problem(502, 'Upstream error', 'Cloudflare did not clear the kept pages. Nothing was cleared.', RELEASE_HOOK);
  }
}

/** @template T @param {() => Promise<T>} read */
function fromOrigin(read) {
  return Effect.tryPromise({ try: read, catch: () => new PagesUnavailable() });
}

/**
 * @param {EdgeRequest} request
 * @param {Env} [env]
 * @param {Context} [ctx]
 */
export function route(request, env, ctx) {
  return Effect.gen(function* () {
    const url = new URL(request.url);
    let out;
    if (url.hostname === CHECK_HOST) out = yield* (yield* Frame)(request, env);
    else if (url.hostname === MTA_STS_HOST) out = (yield* Mail)(request);
    else out = secured(yield* (yield* Site)(request, env, ctx).pipe(
      Effect.catch(error => Effect.succeed(refusal(error, url.pathname))),
    ));
    const source = env?.EDGE_SOURCE;
    if (source && EDGE_SOURCE.test(source)) out.headers.set(EDGE_SOURCE_HEADER, source);
    return /** @type {Response} */ (out);
  });
}

/**
 * `response`, marked for the browser to keep as the compression dictionary when it is one (DICTIONARY_PATH).
 * @param {string} pathname
 * @param {Response} response
 */
function asDictionary(pathname, response) {
  if (DICTIONARY_PATH.test(pathname) && response.status === 200) response.headers.set('Use-As-Dictionary', USE_AS_DICTIONARY);
  return response;
}

/**
 * @param {EdgeRequest} request
 * @param {Env | undefined} env
 * @param {Context | undefined} ctx
 */
function respond(request, env, ctx) {
  return Effect.gen(function* () {
    const url = new URL(request.url);
    if (ALIASES.has(url.hostname)) return Response.redirect(atOrigin(url.pathname, url.search).toString(), 301);
    if (url.protocol === 'http:') {
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === ERROR_TUNNEL) return /** @type {Response} */ (yield* (yield* Reports)(request, env));
    if (url.pathname === RELEASE_HOOK) return /** @type {Response} */ (yield* (yield* Kept).release(request, env));
    const moved = legacyRedirect(url.pathname);
    if (moved) return Response.redirect(atOrigin(moved, url.search).toString(), 301);
    const isApi = url.pathname.startsWith('/api/');
    const readOnly = request.method === 'GET' || request.method === 'HEAD';

    if (isApi && !readOnly) {
      const res = problem(405, 'Method Not Allowed', 'This API is read-only: only GET and HEAD exist.', url.pathname);
      res.headers.set('Allow', 'GET, HEAD');
      return res;
    }

    return yield* respondPage(request, ctx, url);
  });
}

/**
 * Serve a Pages route, including its negotiated markdown and compressed forms.
 * @param {EdgeRequest} request
 * @param {Context | undefined} ctx
 * @param {URL} url
 */
function respondPage(request, ctx, url) {
  return Effect.gen(function* () {
    const accept = request.headers.get('Accept') ?? '';
    const isApi = url.pathname.startsWith('/api/');
    const readOnly = request.method === 'GET' || request.method === 'HEAD';

    // Cloudflare rewrites the Accept-Encoding a Worker sees (a client that sent only `gzip` arrives
    // taking br too) and keeps what the client sent in cf.clientAcceptEncoding. Reading the header
    // alone sent Brotli to gzip-only clients, which Cloudflare then had to decode for them and,
    // under no-transform, could not compress again: 74,290 B for the home page instead of 18,809 B
    // (production, 22 Nov 2026, rolled back within minutes).
    const clientEncoding = request.cf?.clientAcceptEncoding ?? request.headers.get('Accept-Encoding');
    const useBrotli = readOnly && !request.headers.has('Range') && acceptsBrotli(clientEncoding);

    const pages = yield* Pages;
    const compressed = yield* Compression;
    const kept = yield* Kept;
    const twin = readOnly && prefers(accept, 'text/markdown', 'text/html') ? twinPath(url.pathname) : null;
    if (twin) {
      const file = useBrotli ? brotliFile(twin) : null;
      const copy = file ? yield* fromOrigin(() => compressed(request, twin, file, null)) : null;
      if (copy) {
        copy.headers.set('Content-Location', twin);
        copy.headers.set('Accept-Ranges', 'none');
        return copy;
      }
      // Negotiation serves the whole twin. Revalidate against the twin itself, without asking
      // Pages for a byte range in its choice of content coding.
      const res = yield* fromOrigin(() => fetch(pages.request(atPages(twin), request, CACHE_VALIDATORS)));
      if (res.ok || res.status === 304) {
        const out = withVary(res);
        out.headers.set('Content-Type', MARKDOWN);
        out.headers.set('Content-Location', twin);
        out.headers.set('Accept-Ranges', 'none');
        return out;
      }
      res.body?.cancel().catch(() => {});
    }

    const policy = readOnly ? cachePolicy(url.pathname, url.search) : null;
    const brotli = useBrotli ? brotliFile(url.pathname) : null;
    if (brotli) {
      const page = request.method === 'GET' && brotli.type.startsWith('text/html');
      const dictionary = page && acceptsCoding(clientEncoding, 'dcz') ? availableDictionary(request.headers.get('Available-Dictionary')) : null;
      const copy = yield* fromOrigin(() => page ? kept.page(request, url.pathname, brotli, policy, ctx, dictionary) : compressed(request, url.pathname, brotli, policy));
      if (copy) return asDictionary(url.pathname, copy);
    }
    const res = yield* fromOrigin(() => pages.file(url, request, policy));

    if (res.status >= 300 && res.status < 400 && res.headers.has('Location')) {
      const back = fromPages(res.headers.get('Location'), url.search);
      // Anywhere else means the Pages site is misconfigured (a custom domain put
      // back on it sends every file to automancer.uk, which would loop forever).
      if (!back) return yield* new BadOrigin();
      const out = withVary(res);
      out.headers.set('Location', back);
      return out;
    }
    if (res.status >= 400 && (isApi || prefers(accept, 'application/json', 'text/html'))) {
      return res.status === 404
        ? problem(404, 'Not Found', `No resource at ${url.pathname}. Every endpoint is listed at ${ORIGIN}/api/index.json.`, url.pathname)
        : problem(res.status >= 500 ? 502 : res.status, 'Upstream error', `The static host answered HTTP ${res.status}. Try again shortly.`, url.pathname);
    }
    if (res.status === 404 && prefers(accept, 'text/markdown', 'text/html')) return markdownNotFound(url.pathname);

    const out = withVary(res);
    // A 304 carries the new lifetime too, so a copy cached under the old one is renewed.
    if (policy && (res.ok || res.status === 304)) {
      out.headers.set('Cache-Control', policy.browser);
      out.headers.delete('Expires');
    }
    if (isHtml(out)) {
      out.headers.set('Accept-Ranges', 'none');
      out.headers.delete('Content-Length');
      if (res.ok) out.headers.set('Link', pageLinks(url.pathname));
      if (!out.body) return out;
      // The page is drawn here, on automancer.uk, and nowhere else (OFFSITE_LOCK).
      const body = unlocked(out.body);
      return res.ok && request.method === 'GET'
        ? yield* fromOrigin(() => withDisplayFontPreload(body, out))
        : new Response(body, out);
    }
    if (url.pathname === '/.well-known/api-catalog') {
      out.headers.set('Content-Type', 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"');
    }
    return asDictionary(url.pathname, out);
  });
}
