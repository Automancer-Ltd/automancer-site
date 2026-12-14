// Keep the scripts and dictionary an earlier page can still name (t26531).
// The deploy provides the previous signed Pages archive's files. The public site is read only
// after publishing, to compare the bytes it serves with the new signed archive's ledger.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

export const LEDGER_PATH = '/_carried.json';
// Kept pages live for 7 days. One more day covers browser caches and clock differences.
export const KEEP_DAYS = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
const CARRIED_DIRS = ['_astro', '_dictionary'];
const CARRIED_FILE = /^\/(?:_astro\/(?!\.{1,2}$)[\w.-]+|_dictionary\/[0-9a-f]{16}\.txt)$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** @param {string | Uint8Array} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** @param {unknown} name */
const isCarriedFile = (name) => typeof name === 'string' && CARRIED_FILE.test(name) && !name.endsWith('.br');

/**
 * @typedef {{ path: string, retired: string | null, sha256?: string }} LedgerEntry
 */

/**
 * @param {Buffer} bytes
 * @returns {LedgerEntry[]}
 */
function readLedger(bytes) {
  const { files } = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(files) || !files.length) throw new Error('empty or invalid asset list');
  const seen = new Set();
  for (const entry of files) {
    if (!isCarriedFile(entry?.path) || seen.has(entry.path)
      || (entry.retired !== null && (typeof entry.retired !== 'string' || !Number.isFinite(Date.parse(entry.retired))))
      || (entry.sha256 !== undefined && (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)))) {
      throw new Error('invalid or duplicate asset entry');
    }
    seen.add(entry.path);
  }
  return /** @type {LedgerEntry[]} */ (files);
}

/** @param {Buffer} bytes */
export function readSignedLedger(bytes) {
  return readLedger(bytes).map((file) => {
    if (!file.sha256) throw new Error('signed asset ledger has missing digests');
    return { ...file, sha256: file.sha256 };
  });
}

/** @param {string} file */
function readIfPresent(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    return null;
  }
}

/** @param {string} dist */
function builtFiles(dist) {
  return CARRIED_DIRS.flatMap((dir) => {
    const directory = path.join(dist, dir);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((file) => file.isFile() && isCarriedFile(`/${dir}/${file.name}`))
      .map((file) => {
        const name = `/${dir}/${file.name}`;
        return { path: name, retired: null, sha256: sha256(fs.readFileSync(path.join(dist, name))) };
      });
  });
}

/**
 * @param {string} file
 * @param {Buffer} bytes
 */
function matchingBrotli(file, bytes) {
  try {
    const copy = readIfPresent(`${file}.br`);
    return copy && zlib.brotliDecompressSync(copy, { maxOutputLength: bytes.length }).equals(bytes) ? copy : null;
  } catch {
    return null;
  }
}

/**
 * Keep each asset's original retirement date and never overwrite a file the new build made.
 * @param {{ dist: string, previousDist?: string, now?: number, log?: (line: string) => void }} options
 */
export function carryForward({ dist, previousDist = '', now = Date.now(), log = console.log }) {
  const built = builtFiles(dist);
  const own = new Set(built.map((file) => file.path));
  /** @type {LedgerEntry[]} */
  let previous = [];
  try {
    if (previousDist) previous = readLedger(fs.readFileSync(path.join(previousDist, LEDGER_PATH)));
  } catch (error) {
    log(`carry-forward: WARNING previous archive's ledger could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!previous.length) log('carry-forward: WARNING no verified asset list available; nothing carried');

  const carried = [];
  const missing = [];
  for (const entry of previous) {
    if (own.has(entry.path)) continue;
    const retired = entry.retired ?? new Date(now).toISOString();
    if (now - Date.parse(retired) >= KEEP_DAYS * DAY_MS) continue;

    const source = path.join(previousDist, entry.path);
    const target = path.join(dist, entry.path);
    const bytes = readIfPresent(source);
    const digest = bytes && sha256(bytes);
    if (!bytes || (entry.sha256 && entry.sha256 !== digest)) {
      missing.push(entry.path);
      log(`carry-forward: WARNING ${entry.path} missing or different from the previous archive's ledger; skipped`);
      continue;
    }
    const copy = matchingBrotli(source, bytes);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: 'wx' });
    if (copy) fs.writeFileSync(`${target}.br`, copy, { flag: 'wx' });
    carried.push({ path: entry.path, retired, sha256: digest });
    log(`carry-forward: ${entry.path} (${bytes.length} B, Brotli ${copy?.length ?? 'none'}), retired ${retired}`);
  }

  const doc = `${JSON.stringify({
    about:
      'Files under /_astro/ and /_dictionary/ this release serves. retired is when a build stopped making the file; '
      + `it is carried forward for ${KEEP_DAYS} days after that, so a page an edge cache or browser kept from an earlier release still loads them.`,
    keepDays: KEEP_DAYS,
    files: [...built, ...carried].sort((a, b) => a.path.localeCompare(b.path)),
  }, null, 2)}\n`;
  const out = path.join(dist, LEDGER_PATH);
  fs.writeFileSync(out, doc);
  fs.writeFileSync(`${out}.br`, zlib.brotliCompressSync(Buffer.from(doc), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY },
  }));

  log(`carry-forward: ${built.length} files built, ${carried.length} carried from the previous signed release`);
  return { built, carried, missing };
}

/**
 * Compare the public ledger and every listed file with the ledger in the signed release.
 * @param {{ from: string, manifest: Buffer, fetcher?: typeof fetch }} options
 */
export async function checkCarried({ from, manifest, fetcher = fetch }) {
  const files = readSignedLedger(manifest);
  const expected = [[LEDGER_PATH, sha256(manifest)], ...files.map((file) => [file.path, file.sha256])];
  const results = await Promise.all(expected.map(async ([name, digest]) => {
    try {
      const res = await fetcher(new URL(name, from), {
        headers: { 'Accept-Encoding': 'identity', Accept: '*/*' },
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status !== 200) {
        await res.body?.cancel();
        return `${name} returned HTTP ${res.status}`;
      }
      if (sha256(Buffer.from(await res.arrayBuffer())) !== digest) return `${name} SHA-256 differs`;
      return null;
    } catch (error) {
      return `${name} ${error instanceof Error ? error.message : String(error)}`;
    }
  }));
  return { files: files.length, carried: files.filter((file) => file.retired).length, failed: results.filter(Boolean) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  /**
   * @template {string | undefined} [F=undefined]
   * @param {string} name
   * @param {F} [fallback]
   * @returns {string | F}
   */
  const flag = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? /** @type {F} */ (fallback);
  if (args.includes('--check')) {
    const manifest = flag('manifest');
    if (!manifest) throw new Error('--check requires --manifest=<ledger from the signed Pages archive>');
    const { files, carried, failed } = await checkCarried({
      from: flag('from', 'https://automancer.uk'),
      manifest: fs.readFileSync(manifest),
    });
    for (const line of failed) console.log(`carry-forward: FAIL ${line}`);
    if (!failed.length) console.log(`carry-forward: ledger and all ${files} live files match the signed archive (${carried} carried)`);
    process.exitCode = failed.length ? 1 : 0;
  } else {
    carryForward({ dist: flag('dist', 'dist'), previousDist: flag('previous-dist') });
  }
}
