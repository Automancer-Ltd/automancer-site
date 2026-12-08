// Whether the live edge Worker can serve a signed release again (t33465).
//
// A restore publishes an earlier release's archive behind the Worker that is live now
// (ops/edge/worker.js at the restoring commit). Every built page hides itself behind
// OFFSITE_LOCK until the Worker takes the lock out; a page whose lock this Worker does not
// recognise would be served blank, and every later check would still pass, because the
// live bytes would match the archive. So refuse the restore before publishing instead.
//
// Usage: node ops/ci/restorable.mjs <extracted release directory>
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { legacyRedirect, withoutLock } from '../edge/worker.js';

const root = path.resolve(process.argv[2] ?? '');
const pages = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
  .map((entry) => '/' + path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  // Legacy redirect stubs carry no lock: the Worker answers their URLs with a 301.
  .filter((route) => !legacyRedirect(route));

if (!pages.includes('/index.html') || !pages.includes('/404.html')) {
  console.error(`restorable: ${root} is not a site release (no home or recovery page)`);
  process.exit(1);
}
const blank = pages.filter((route) => {
  const html = readFileSync(path.join(root, route), 'utf8');
  return withoutLock(html) === html;
});
if (blank.length > 0) {
  console.error(`restorable: the live edge Worker would serve ${blank.length} of ${pages.length} pages blank: their off-site lock is not the one ops/edge/worker.js takes out (${blank.slice(0, 5).join(', ')})`);
  process.exit(1);
}
console.log(`restorable: the live edge Worker takes the off-site lock out of all ${pages.length} pages`);
