// Compare the live response bodies with the verified Pages archive, never with a live manifest.
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LEDGER_PATH, readSignedLedger } from './carry-forward.mjs';
import { brotliFile, dczDictionary, legacyRedirect, twinPath, withoutLock } from './edge/worker.js';

const PARALLEL = 8;
const REQUEST_TIMEOUT_MS = 15_000;

/** @typedef {{ route: string, accept: string, encoding: 'identity' | 'br' | 'dcz', digest: string, status: number, dictionary?: string, html: boolean }} Probe */

/** @param {Buffer} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** @param {string} dir @returns {Probe[]} */
function archiveProbes(dir) {
  const root = path.resolve(dir);
  const files = new Map(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const route = '/' + path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/');
      return [route, file];
    }));
  if (!files.has('/index.html') || !files.has('/404.html')) throw new Error('archive is missing the home or recovery page');

  for (const entry of readSignedLedger(readFileSync(path.join(root, LEDGER_PATH)))) {
    const file = files.get(entry.path);
    if (!file || sha256(readFileSync(file)) !== entry.sha256) throw new Error(`archive ledger disagrees with ${entry.path}`);
  }

  /** @type {Probe[]} */
  const probes = [];
  for (const [name, file] of files) {
    const original = name.replace(/\.(br|dcz)$/, '');
    if (legacyRedirect(original)) continue; // The public request is a redirect, checked by verify-production.sh.
    if (!files.has(original)) throw new Error(`archive has a compressed copy without its source: ${name}`);

    const html = original.endsWith('.html');
    const route = original.replace(/\/index\.html$/, '/');
    const bytes = readFileSync(file);
    /** @type {Probe['encoding']} */
    const encoding = name.endsWith('.dcz') ? 'dcz' : name.endsWith('.br') ? 'br' : 'identity';
    if (encoding === 'br' && brotliFile(route)?.path !== name) throw new Error(`archive has no Brotli route for ${name}`);
    const dictionary = encoding === 'dcz' && dczDictionary(bytes);
    if (encoding === 'dcz' && (!html || !dictionary)) throw new Error(`archive has an invalid dictionary copy: ${name}`);
    const digest = sha256(html && encoding === 'identity' ? Buffer.from(withoutLock(bytes.toString('utf8'))) : bytes);
    const probe = { route, accept: html ? 'text/html' : '*/*', encoding, digest, status: 200, html };
    probes.push(dictionary ? { ...probe, dictionary: `:${Buffer.from(dictionary, 'hex').toString('base64')}:` } : probe);

    if (original.endsWith('.md')) {
      const page = original === '/index.md' ? '/' : original.replace(/\.md$/, '/');
      if (files.has(`${page}index.html`) && twinPath(page) === original) {
        probes.push({ ...probe, route: page, accept: 'text/markdown' });
      }
    }
    if (original === '/404.html' && encoding === 'identity') {
      probes.push({ ...probe, route: `/this-route-must-not-exist-${randomUUID()}`, status: 404 });
    }
  }
  return probes;
}

/** @param {URL} from @param {Probe} probe @returns {Promise<void>} */
async function checkBody(from, probe) {
  const get = from.protocol === 'https:' ? httpsGet : httpGet;
  const headers = {
    Accept: probe.accept,
    'Accept-Encoding': probe.dictionary ? 'br, dcz' : probe.encoding,
    // Read the freshly published compressed page instead of the previous release's kept copy.
    ...(probe.html && probe.encoding !== 'identity' && { 'Cache-Control': 'no-cache' }),
    ...(probe.dictionary && { 'Available-Dictionary': probe.dictionary }),
  };
  await new Promise((resolve, reject) => {
    get(new URL(probe.route, from), { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }, (res) => {
      const encoding = res.headers['content-encoding'] ?? 'identity';
      if (res.statusCode !== probe.status || encoding !== probe.encoding) {
        res.destroy();
        reject(new Error(`expected HTTP ${probe.status} (${probe.encoding}), got ${res.statusCode} (${encoding})`));
        return;
      }
      const digest = createHash('sha256');
      res.on('data', (chunk) => digest.update(chunk));
      res.on('error', reject);
      res.on('end', () => {
        if (digest.digest('hex') !== probe.digest) reject(new Error('SHA-256 differs from the signed archive'));
        else resolve(undefined);
      });
    }).on('error', reject);
  });
}

/** @param {{ archiveDir: string, from: string }} options */
export async function verifyReleaseBytes({ archiveDir, from }) {
  const origin = new URL(from);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.href !== `${origin.origin}/`) {
    throw new Error('--from must be an HTTP(S) origin');
  }
  const probes = archiveProbes(archiveDir);
  const queue = probes.values();
  /** @type {string[]} */
  const failures = [];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let next = queue.next(); !next.done; next = queue.next()) {
      const probe = next.value;
      try {
        await checkBody(origin, probe);
      } catch (error) {
        failures.push(`${probe.route} (${probe.accept}, ${probe.encoding}): ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }));
  return { checked: probes.length, failures: failures.sort() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const archiveDir = process.argv[2];
  const from = process.argv[3] ?? 'https://automancer.uk';
  if (!archiveDir) throw new Error('usage: node ops/verify-release-bytes.mjs <extracted verified Pages archive> [origin]');
  const { checked, failures } = await verifyReleaseBytes({ archiveDir, from });
  for (const failure of failures) console.error(`release bytes: FAIL ${failure}`);
  console.log(`release bytes: ${checked - failures.length} of ${checked} live response bodies match the signed archive`);
  process.exitCode = failures.length ? 1 : 0;
}
