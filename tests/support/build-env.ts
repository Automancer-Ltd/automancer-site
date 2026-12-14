/**
 * The monitoring destination every test build uses, so the audited dist/ has
 * the same shape as the one deploy.yml ships: the Sentry bootstrap on every
 * page and the lazily loaded SDK chunk beside it. It cannot receive reports
 * (`.invalid` never resolves), and the journey's telemetry test intercepts
 * delivery anyway.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const TEST_SENTRY_DSN = 'https://public@example.invalid/1';

/**
 * Everything the build reads. A file here newer than dist/index.html means
 * dist/ was not built from this tree (the same list ops/verify.mjs has always
 * checked; tests and the visitor journey use it too now).
 */
const BUILD_INPUTS = ['src', 'public', 'ops', 'astro.config.mjs', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json'];

/**
 * What the audited build adds to the environment (Vitest's global setup and
 * ops/verify.mjs). Vitest sets NODE_ENV=test, and Astro derives
 * `import.meta.env.PROD` from it: left inherited, the audited dist/ would be a
 * non-production build, with `draft: true` entries in it and PROD-gated code
 * unlike the artifact the deploy ships. Without a DSN the Sentry bootstrap and
 * its SDK chunk are left out, so the storage and weight audits would never
 * read them.
 */
export function auditBuildEnv(env: Record<string, string | undefined>): Record<string, string> {
  return { NODE_ENV: 'production', PUBLIC_AUT_SENTRY_WEB_DSN: env.PUBLIC_AUT_SENTRY_WEB_DSN || TEST_SENTRY_DSN };
}

/**
 * Where the audited build records its settings: outside dist/, so nothing
 * ships it, and under node_modules, so `git clean` leaves it alone.
 */
function auditStampPath(root: string): string {
  return join(root, 'node_modules', '.cache', 'automancer-site', 'audit-build.json');
}

/** A hash of the audit settings, so the stamp never holds a DSN value. */
function auditFingerprint(env: Record<string, string | undefined>): string {
  const settings = Object.entries(auditBuildEnv(env)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(settings)).digest('hex');
}

/**
 * Newest modification time under `entry`, in milliseconds (0 when it does not exist).
 * @param {string} entry
 * @returns {number}
 */
function newest(entry: string): number {
  let stat;
  try {
    stat = statSync(entry);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) return stat.mtimeMs;
  let latest = stat.mtimeMs;
  for (const name of readdirSync(entry)) latest = Math.max(latest, newest(join(entry, name)));
  return latest;
}

/** Why dist/ is not this tree's build, or null when it is. */
function staleDist(root: string): string | null {
  const built = newest(join(root, 'dist', 'index.html'));
  if (built === 0) return 'there is no dist/';
  const changed = BUILD_INPUTS.find((entry) => newest(join(root, entry)) > built);
  return changed ? `${changed} changed after dist/ was built` : null;
}

/**
 * Records that dist/ was just built with the audit settings. The stamp keeps
 * dist/index.html's build time, so any later build (a plain `pnpm run build`,
 * for one) makes the record stop matching.
 */
export function recordAuditBuild(root: string, env: Record<string, string | undefined>): void {
  const distMtimeMs = statSync(join(root, 'dist', 'index.html')).mtimeMs;
  const stamp = auditStampPath(root);
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, JSON.stringify({ fingerprint: auditFingerprint(env), distMtimeMs }));
}

/**
 * Why dist/ is not this tree's audit build for these settings, or null when it
 * is. One answer for `check`, `test` and the visitor journey, so they agree on
 * when a build is safe to reuse.
 */
export function auditBuildProblem(root: string, env: Record<string, string | undefined>): string | null {
  const stale = staleDist(root);
  if (stale) return stale;
  let stamp: { fingerprint?: unknown; distMtimeMs?: unknown };
  try {
    stamp = JSON.parse(readFileSync(auditStampPath(root), 'utf8'));
  } catch {
    return 'dist/ was not built with the audit settings (no record of that build)';
  }
  if (stamp.distMtimeMs !== statSync(join(root, 'dist', 'index.html')).mtimeMs) {
    return 'dist/ was rebuilt after its audit build';
  }
  if (stamp.fingerprint !== auditFingerprint(env)) {
    return 'dist/ was built with other monitoring settings than the audit uses';
  }
  return null;
}
