// What Chrome on a phone fetches ahead of a tap while a page arrives, and what that costs the page
// (t29883). On a phone Chrome reads the `eager` Speculation Rules (BaseLayout.astro) as "every
// eligible link on screen for 50 ms", so the first screen's links are prefetched while the page's
// own fonts are still on the way. Each page opens in a fresh phone context (Chromium's phone
// heuristics follow the emulated device) and reports every prefetch with its bytes on the wire,
// when the last web font arrived and when the load event fired.
//
// Run it through ops/perf/slow-link.mjs (--proxy) to see the cost: Chromium's own throttling never
// slows a prefetch, so only a shaped link shows it competing with the fonts. --rules-from=<dist>
// swaps that build's rules into each production page (and its hash into the page's CSP), so a
// change to the rules is measured on the real network before it ships; `--ab` runs production's
// own rules and the swapped ones alternately and prints both.
//
// usage, from the repository root (needs `pnpm exec playwright install chromium`):
//   node ops/perf/phone-speculation.mjs <base-url> [--paths=/,/services/] [--rounds=1]
//     [--proxy=http://127.0.0.1:<port>] [--rules-from=dist] [--ab]
// With no --paths it reads every page from <base-url>/sitemap-0.xml. Prints one line per page
// and variant (medians when --rounds > 1) and the totals.
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const [base, ...flags] = process.argv.slice(2);
if (!base) throw new Error('usage: phone-speculation.mjs <base-url> [--paths=…] [--rounds=n] [--proxy=url] [--rules-from=dist] [--ab]');
/** @param {string} name */
const flag = (name) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);
const rounds = Number(flag('rounds') ?? 1);
const proxy = flag('proxy');
const rulesFrom = flag('rules-from');
const ab = flags.includes('--ab');
const paths = flag('paths')?.split(',')
  ?? [...(await (await fetch(new URL('/sitemap-0.xml', base))).text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1] ?? '/').pathname);

const RULES = /<script type="speculationrules">([^<]*)<\/script>/;
/** @param {string} text */
const sha = (text) => createHash('sha256').update(text).digest('base64');
/**
 * Production's page with the rules `rulesFrom` built for it, its CSP allowing them.
 * @param {string} html
 * @param {string} path
 */
function withBuiltRules(html, path) {
  const file = `${rulesFrom}${path.endsWith('/') ? `${path}index.html` : path}`;
  const built = RULES.exec(fs.readFileSync(file, 'utf8'))?.[1];
  const live = RULES.exec(html)?.[1];
  if (built === undefined || live === undefined) throw new Error(`${path}: no speculation rules to swap`);
  if (!html.includes(sha(live))) throw new Error(`${path}: the page's CSP does not name its rules' hash`);
  return html.replace(RULES, () => `<script type="speculationrules">${built}</script>`).replace(sha(live), sha(built));
}

/** @param {(number | null)[]} xs */
const median = (xs) => {
  const s = /** @type {number[]} */ (xs.filter((x) => x != null)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] ?? null : null;
};

/** @typedef {{ prefetches: string[], prefetchBytes: number, fonts: number | null, load: number }} Visit */
const variants = rulesFrom ? (ab ? ['live', 'built'] : ['built']) : ['live'];
const browser = await chromium.launch({ channel: 'chromium', ...(proxy ? { proxy: { server: proxy } } : {}) });
/** @type {Record<string, { prefetches: number, bytes: number }>} */
const totals = {};
for (const path of paths) {
  const url = new URL(path, base).href;
  const html = rulesFrom ? await (await fetch(url, { headers: { accept: 'text/html' } })).text() : '';
  /** @type {Record<string, Visit[]>} */
  const visits = {};
  for (let round = 0; round < rounds; round++) {
    for (const variant of variants) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
      const page = await context.newPage();
      if (rulesFrom) {
        // Both variants are answered from here, so the page's own bytes cost each the same.
        const body = variant === 'built' ? withBuiltRules(html, path) : html;
        await page.route(url, (route) => (route.request().resourceType() === 'document'
          ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body })
          : route.continue()));
      }
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      /** @type {Map<string, { url: string, bytes: number }>} */
      const prefetched = new Map();
      cdp.on('Network.requestWillBeSent', (e) => {
        if (e.type === 'Prefetch') prefetched.set(e.requestId, { url: new URL(e.request.url).pathname, bytes: 0 });
      });
      cdp.on('Network.loadingFinished', (e) => {
        const p = prefetched.get(e.requestId);
        if (p) p.bytes = e.encodedDataLength;
      });
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForTimeout(2000);
      const timing = await page.evaluate(() => {
        const fonts = performance.getEntriesByType('resource')
          .map((e) => /** @type {PerformanceResourceTiming} */ (e))
          .filter((e) => e.name.endsWith('.woff2'));
        const nav = /** @type {PerformanceNavigationTiming} */ (performance.getEntriesByType('navigation')[0]);
        return { fonts: fonts.length ? Math.round(Math.max(...fonts.map((e) => e.responseEnd))) : null, load: Math.round(nav.loadEventStart) };
      });
      const list = [...prefetched.values()];
      (visits[variant] ??= []).push({ prefetches: list.map((p) => `${p.url}(${(p.bytes / 1024).toFixed(1)})`), prefetchBytes: list.reduce((a, p) => a + p.bytes, 0), ...timing });
      await context.close();
    }
  }
  for (const [variant, vs] of Object.entries(visits)) {
    const first = /** @type {Visit} */ (vs[0]);
    const kb = Math.round((median(vs.map((v) => v.prefetchBytes)) ?? 0) / 1024);
    const t = (totals[variant] ??= { prefetches: 0, bytes: 0 });
    t.prefetches += first.prefetches.length;
    t.bytes += median(vs.map((v) => v.prefetchBytes)) ?? 0;
    console.log(`${path.padEnd(44)} ${variant.padEnd(5)} ${String(first.prefetches.length).padStart(2)} prefetches ${String(kb).padStart(3)} KB  fonts ${median(vs.map((v) => v.fonts))} ms  load ${median(vs.map((v) => v.load))} ms  ${first.prefetches.join(' ')}`);
  }
}
await browser.close();
for (const [variant, t] of Object.entries(totals)) console.log(`total ${variant}: ${paths.length} pages, ${t.prefetches} prefetches, ${Math.round(t.bytes / 1024)} KB`);
