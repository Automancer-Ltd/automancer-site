/**
 * Vitest global setup: make sure `dist/` is this tree's audit build.
 *
 * Every test in this suite runs against `dist/` — the bytes GitHub Pages
 * will actually serve — never against source templates. A `check` (or a
 * journey, or an earlier `test`) already built it with the same monitoring
 * settings, so reuse that build instead of paying for it twice; build only
 * when `auditBuildProblem` says the existing dist/ cannot be trusted.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditBuildEnv, auditBuildProblem, recordAuditBuild } from './support/build-env';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export default function globalSetup(): void {
  if (process.env.SKIP_BUILD === '1') {
    return;
  }
  const why = auditBuildProblem(ROOT, process.env);
  if (!why) {
    console.log('test: reusing dist/, built with the audit settings');
    return;
  }
  console.log(`test: building first, because ${why}`);
  // The bytes production serves, monitoring included (auditBuildEnv says why).
  const result = spawnSync('pnpm', ['run', 'build'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...auditBuildEnv(process.env) },
  });
  if (result.status !== 0) {
    throw new Error(
      '`pnpm run build` failed — the test suite audits dist/ and cannot run without a fresh production build.'
    );
  }
  recordAuditBuild(ROOT, process.env);
}
