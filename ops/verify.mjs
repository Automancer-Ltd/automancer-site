// The repository's verdict on the working tree (t28204). `pnpm run verify` (what CI, the deploy and
// the preview gate run) and `pnpm run check` (the quick loop) are both this script.
//
//   node ops/verify.mjs           lint, TypeScript, the production-shaped build, then the dist/
//                                 audit (Vitest) with Astro's check of .astro files beside it
//   node ops/verify.mjs --quick   lint, TypeScript and the audit, without the Astro check; builds only
//                                 when dist/ is missing, older than a file the build reads, or not
//                                 the audit build (a plain `pnpm run build` has other monitoring
//                                 settings), so it never audits a dist/ your change did not make
//
// SKIP_BUILD=1 audits the dist/ already there, as the deploy does on the bytes it publishes. It
// never rebuilds: an unsuitable dist/ fails the audit's own checks.
//
// The Astro check only reads: the content types the build has just written to .astro/, and the
// source. Nothing after the build writes .astro/, and `astro-check` never syncs, so it runs beside
// the audit. Beside the build instead, the build's own sync would rewrite the files it is reading.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditBuildEnv, auditBuildProblem, recordAuditBuild } from '../tests/support/build-env.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = path.join(ROOT, 'node_modules', '.bin');
const env = { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH ?? ''}` };

/**
 * Runs a command; resolves to its exit code. `quiet` keeps its output to print later.
 * @param {string} command
 * @param {string[]} args
 * @param {{ extraEnv?: Record<string, string>, quiet?: boolean }} [options]
 * @returns {Promise<{ code: number, output: string }>}
 */
function run(command, args, { extraEnv = {}, quiet = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...env, ...extraEnv },
      stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let output = '';
    if (quiet) for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk) => (output += chunk));
    child.on('error', (error) => resolve({ code: 1, output: `${output}${error.message}\n` }));
    child.on('close', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), output }));
  });
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {Record<string, string>} [extraEnv]
 */
async function step(command, args, extraEnv = {}) {
  const { code } = await run(command, args, { extraEnv });
  if (code !== 0) process.exit(code);
}

const quick = process.argv.includes('--quick');

await step('pnpm', ['run', 'lint']);
await step('pnpm', ['run', 'typecheck:ts']);

const skip = process.env.SKIP_BUILD === '1';
const why = skip ? null : quick ? auditBuildProblem(ROOT, process.env) : 'verify always builds';
if (why) {
  if (quick) console.log(`\nverify: building first, because ${why}`);
  await step('pnpm', ['run', 'build'], auditBuildEnv(process.env));
  recordAuditBuild(ROOT, process.env);
} else if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
  console.error('verify: SKIP_BUILD=1, but there is no dist/ to audit');
  process.exit(1);
} else if (quick && !skip) {
  console.log('\nverify: reusing dist/, built with the audit settings');
}

// @astrojs/check's own CLI, not `astro check`: the Astro CLI refuses TypeScript 7 while the
// checker runs on the TypeScript 6 copy bound to @astrojs/check (docs/adr/0003).
const types = quick ? null : run('astro-check', [], { quiet: true });
const audit = await run('vitest', ['run'], { extraEnv: { SKIP_BUILD: '1' } });
let failed = audit.code !== 0;
if (types) {
  const { code, output } = await types;
  console.log(`\n$ astro-check (ran beside the audit)\n${output.trimEnd()}`);
  failed ||= code !== 0;
}
process.exit(failed ? 1 : 0);
