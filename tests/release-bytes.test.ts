import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { carryForward } from '../ops/carry-forward.mjs';
import { serveSite } from '../ops/edge/local.mjs';
import { OFFSITE_LOCK, withoutLock } from '../ops/edge/worker.js';
import { verifyReleaseBytes } from '../ops/verify-release-bytes.mjs';
import { dczOf } from '../src/integrations/compression-dictionary';
import { brotliOf } from '../src/integrations/precompress';

it('detects changes to public data and compressed pages even when the URLs still work', async () => {
  const root = await mkdtemp(join(tmpdir(), 'release-bytes-'));
  const archiveDir = join(root, 'archive');
  const dist = join(root, 'live');
  try {
    await mkdir(join(archiveDir, '_astro'), { recursive: true });
    await mkdir(join(archiveDir, 'api'));
    const home = Buffer.from(`<html><head>${OFFSITE_LOCK}</head><body>Home</body></html>`);
    await writeFile(join(archiveDir, 'index.html'), home);
    await writeFile(join(archiveDir, 'index.html.br'), await brotliOf('index.html', home));
    await writeFile(join(archiveDir, 'index.html.dcz'),
      await dczOf(Buffer.from(withoutLock(home.toString())), Buffer.from('shared page frame')));
    await writeFile(join(archiveDir, 'index.md'), '# Home\n');
    await writeFile(join(archiveDir, '404.html'), '<html><body>Page missing</body></html>');
    await writeFile(join(archiveDir, 'api/services.json'), '{"priceFrom":450}');
    await writeFile(join(archiveDir, '_astro/site.js'), 'export {};');
    carryForward({ dist: archiveDir, log: () => {} });
    await cp(archiveDir, dist, { recursive: true });

    const site = await serveSite({ dist });
    try {
      const verify = () => verifyReleaseBytes({ archiveDir, from: site.url });
      expect((await verify()).failures).toEqual([]);

      await writeFile(join(dist, 'api/services.json'), '{"priceFrom":45}');
      await writeFile(join(dist, 'index.html.br'), await brotliOf('index.html', Buffer.from('<html>Old home</html>')));
      await rm(join(dist, 'index.html.dcz'));
      const changed = [
        '/ (text/html, br): SHA-256 differs from the signed archive',
        '/ (text/html, dcz): expected HTTP 200 (dcz), got 200 (br)',
        '/api/services.json (*/*, identity): SHA-256 differs from the signed archive',
      ];
      expect((await verify()).failures).toEqual(changed);
      // The watch between releases reads again before failing (t33056): a lasting change still fails.
      expect((await verifyReleaseBytes({ archiveDir, from: site.url, reload: false, attempts: 3, retryDelayMs: 10 }))
        .failures).toEqual(changed);

      await writeFile(join(archiveDir, '_astro/site.js'), 'export const wrong = true;');
      await expect(verify()).rejects.toThrow('archive ledger disagrees with /_astro/site.js');
    } finally {
      await site.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
