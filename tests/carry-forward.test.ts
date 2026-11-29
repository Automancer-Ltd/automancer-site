// A cached page must keep its exact scripts and dictionary across releases.
import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { KEEP_DAYS, LEDGER_PATH, carryForward, checkCarried } from '../ops/carry-forward.mjs';
import { siteFromDist } from '../ops/edge/local.mjs';
import { DIST, allHtmlFiles } from './support/dist';

const FROM = 'https://automancer.uk';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-29T00:00:00Z');
const quiet = () => {};
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const page = allHtmlFiles().find((file) => file.route === '/')!;
const moduleName = /\/_astro\/(BaseLayout[\w.-]+\.js)/.exec(page.html)![1];
const dictionaryName = /\/_dictionary\/([0-9a-f]{16}\.txt)/.exec(page.html)![1];
const moduleIn = (n: number) => `/_astro/${n ? moduleName.replace(/\.js$/, `v${n}.js`) : moduleName}`;
const dictionaryIn = (n: number) => `/_dictionary/${n ? `${String(n).repeat(16)}.txt` : dictionaryName}`;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

function release(n = 0): string {
  const dir = mkdtempSync(join(tmpdir(), 'carry-'));
  made.push(dir);
  for (const sub of ['_astro', '_dictionary']) {
    mkdirSync(join(dir, sub));
    for (const name of readdirSync(join(DIST, sub))) {
      const target = `/${sub}/${name}`.replace(moduleIn(0), moduleIn(n)).replace(dictionaryIn(0), dictionaryIn(n));
      cpSync(join(DIST, sub, name), join(dir, target));
    }
  }
  writeFileSync(join(dir, '404.html'), '<html>404</html>');
  return dir;
}

function makeLedger(dist: string, previousDist?: string, days = 0) {
  return carryForward({ dist, previousDist, now: NOW + days * DAY, log: quiet });
}

const production = (dir: string) => {
  const site = siteFromDist(dir);
  return (input: URL | RequestInfo, init?: RequestInit) => site(new Request(input, init));
};

describe('files an earlier release built stay served', () => {
  it('carries exact bytes from the signed archive, including an archive from before ledger digests', async () => {
    const previous = release();
    const { built } = makeLedger(previous);
    writeFileSync(join(previous, LEDGER_PATH), JSON.stringify({
      files: built.map((file) => ({ path: file.path, retired: file.retired })),
    }));
    const next = release(1);
    const { carried } = makeLedger(next, previous);
    expect(carried.map((file) => file.path)).toEqual([moduleIn(0), dictionaryIn(0)]);
    for (const file of carried) {
      const bytes = readFileSync(join(next, file.path));
      expect(bytes.equals(readFileSync(join(previous, file.path))), file.path).toBe(true);
      expect(brotliDecompressSync(readFileSync(join(next, `${file.path}.br`))).equals(bytes), file.path).toBe(true);
    }
    const manifest = readFileSync(join(next, LEDGER_PATH));
    expect(brotliDecompressSync(readFileSync(join(next, `${LEDGER_PATH}.br`))).equals(manifest)).toBe(true);
    expect(await checkCarried({ from: FROM, manifest, fetcher: production(next) })).toEqual({
      files: built.length + 2,
      carried: 2,
      failed: [],
    });
  });

  it('keeps the retirement date, then drops the files after 8 days', () => {
    const first = release();
    makeLedger(first);
    const second = release(1);
    makeLedger(second, first);
    const third = release(2);
    const soon = makeLedger(third, second, 2);
    expect(Object.fromEntries(soon.carried.map((file) => [file.path, file.retired]))).toEqual({
      [moduleIn(0)]: at(0),
      [dictionaryIn(0)]: at(0),
      [moduleIn(1)]: at(2),
      [dictionaryIn(1)]: at(2),
    });

    const fourth = release(3);
    const late = makeLedger(fourth, third, KEEP_DAYS);
    expect(late.carried.map((file) => file.path)).toEqual([
      moduleIn(1), moduleIn(2), dictionaryIn(1), dictionaryIn(2),
    ]);
    expect(existsSync(join(fourth, moduleIn(0)))).toBe(false);
  });

  it('keeps the new build and skips carrying when its verified source is unavailable', () => {
    const next = release(1);
    const said: string[] = [];
    const result = carryForward({ dist: next, now: NOW, log: (line: string) => said.push(line) });
    expect(result.carried).toEqual([]);
    expect(said.join('\n')).toMatch(/WARNING .*nothing carried/);
    expect(existsSync(join(next, LEDGER_PATH))).toBe(true);
    expect(existsSync(join(next, moduleIn(0)))).toBe(false);
  });

  it.each(['', '{}', '{"files":[]}', '{"files":[{"path":"/_astro/..","retired":null}]}'])(
    'skips carrying when the previous asset list is unreadable (%j)',
    (manifest) => {
      const previous = release();
      writeFileSync(join(previous, LEDGER_PATH), manifest);
      const next = release(1);
      expect(makeLedger(next, previous).carried).toEqual([]);
      expect(existsSync(join(next, moduleIn(0)))).toBe(false);
    },
  );

  it('refuses changed identity bytes and discards a Brotli copy that decodes to different bytes', () => {
    const previous = release();
    makeLedger(previous);
    writeFileSync(join(previous, moduleIn(0)), 'different script bytes');
    writeFileSync(join(previous, `${dictionaryIn(0)}.br`), brotliCompressSync('different dictionary bytes'));
    const next = release(1);
    const result = makeLedger(next, previous);
    expect(result.missing).toEqual([moduleIn(0)]);
    expect(existsSync(join(next, moduleIn(0)))).toBe(false);
    expect(existsSync(join(next, dictionaryIn(0)))).toBe(true);
    expect(existsSync(join(next, `${dictionaryIn(0)}.br`))).toBe(false);
    expect(readFileSync(join(next, moduleIn(1))).equals(readFileSync(join(DIST, moduleIn(0))))).toBe(true);
  });

  it('fails live verification even if a changed file and a changed public ledger both return 200', async () => {
    const previous = release();
    makeLedger(previous);
    const next = release(1);
    makeLedger(next, previous);
    const manifest = readFileSync(join(next, LEDGER_PATH));
    writeFileSync(join(next, moduleIn(0)), 'different script bytes');
    writeFileSync(join(next, LEDGER_PATH), '{}');
    rmSync(join(next, dictionaryIn(0)));
    const site = production(next);
    expect((await site(`${FROM}${moduleIn(0)}`)).status).toBe(200);
    expect((await site(`${FROM}${LEDGER_PATH}`)).status).toBe(200);
    expect((await checkCarried({ from: FROM, manifest, fetcher: site })).failed).toEqual([
      `${LEDGER_PATH} SHA-256 differs`,
      `${moduleIn(0)} SHA-256 differs`,
      `${dictionaryIn(0)} returned HTTP 404`,
    ]);
  });
});
