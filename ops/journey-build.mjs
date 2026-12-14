#!/usr/bin/env node
// The visitor journey builds dist/ the same way `check` and `test` do, then
// records it, so none of the three pays for the build twice (t36716, t37109).
//
// Reuse is safe only while dist/ is this tree's audit build; build-env.ts
// answers that question for all three commands. SKIP_BUILD=1 (CI after
// `verify`, and the deploy) never builds: the journey serves the exact bytes
// the previous step audited.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditBuildEnv, auditBuildProblem, recordAuditBuild } from '../tests/support/build-env.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

if (process.env.SKIP_BUILD !== '1') {
  const why = auditBuildProblem(ROOT, process.env);
  if (why) {
    console.log(`journey: building first, because ${why}`);
    const result = spawnSync('pnpm', ['run', 'build'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, ...auditBuildEnv(process.env) },
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
    recordAuditBuild(ROOT, process.env);
  } else {
    console.log('journey: reusing dist/, built with the audit settings');
  }
}
