// Check-retention waits briefly for a freshly uploaded artifact to appear in the REST API (t42504).
//
// Immediately after actions/upload-artifact finishes, GitHub can answer HTTP 404 for the new
// artifact id for a second or two before failing a deploy or restore that actually kept the
// archive for 90 days. These cases run ops/ci/check-retention.sh against a stand-in `gh`.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '..', 'ops', 'ci', 'check-retention.sh');
const REPO = 'Automancer-Ltd/automancer-site';
const ARTIFACT = '17466340933';

interface Reply {
  status: number;
  stdout?: string;
  stderr?: string;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runCheck(replies: Reply[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'check-retention-'));
  dirs.push(dir);
  const countFile = join(dir, 'count');
  writeFileSync(countFile, '0');
  writeFileSync(join(dir, 'replies.json'), JSON.stringify(replies));
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api ]] || exit 9
count=$(cat "${countFile}")
next=$((count + 1))
echo "$next" > "${countFile}"
reply=$(jq -c --argjson i "$count" '.[$i] // .[-1]' "${join(dir, 'replies.json')}")
code=$(jq -r '.status' <<< "$reply")
out=$(jq -r '.stdout // empty' <<< "$reply")
err=$(jq -r '.stderr // empty' <<< "$reply")
[[ -n $out ]] && printf '%s\\n' "$out"
[[ -n $err ]] && printf '%s\\n' "$err" >&2
exit "$code"
`,
  );
  chmodSync(join(dir, 'gh'), 0o755);
  const result = spawnSync('bash', [SCRIPT, ARTIFACT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: REPO,
      GH_TOKEN: 'unused',
      CHECK_RETENTION_DELAY_SECS: '0',
      ...env,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr,
    calls: Number(readFileSync(countFile, 'utf8').trim()),
  };
}

it('passes immediately when the artifact reports 90 days', () => {
  const out = runCheck([{ status: 0, stdout: '90' }]);
  expect(out).toMatchObject({ status: 0, calls: 1, stdout: `check-retention: artifact ${ARTIFACT} is kept 90 days` });
});

it('retries HTTP 404 until the newly uploaded artifact appears', () => {
  const out = runCheck([
    { status: 1, stderr: 'gh: Not Found (HTTP 404)' },
    { status: 1, stderr: 'gh: Not Found (HTTP 404)' },
    { status: 0, stdout: '90' },
  ]);
  expect(out).toMatchObject({ status: 0, calls: 3, stdout: `check-retention: artifact ${ARTIFACT} is kept 90 days` });
  expect(out.stderr).toContain('not available yet (attempt 1/8)');
  expect(out.stderr).toContain('not available yet (attempt 2/8)');
});

it('retries transient HTTP 5xx responses', () => {
  const out = runCheck([
    { status: 1, stderr: 'gh: Bad Gateway (HTTP 502)' },
    { status: 0, stdout: '90' },
  ]);
  expect(out).toMatchObject({ status: 0, calls: 2 });
});

it('fails after bounded retries when HTTP 404 persists', () => {
  const out = runCheck(
    [{ status: 1, stderr: 'gh: Not Found (HTTP 404)' }],
    { CHECK_RETENTION_ATTEMPTS: '3' },
  );
  expect(out).toMatchObject({ status: 1, calls: 3 });
  expect(out.stderr).toContain('gh: Not Found (HTTP 404)');
});

it('fails immediately on non-retryable HTTP errors', () => {
  const out = runCheck([{ status: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' }]);
  expect(out).toMatchObject({ status: 1, calls: 1 });
  expect(out.stderr).toContain('HTTP 403');
});

it('fails immediately when retention is shorter than promised', () => {
  const out = runCheck([{ status: 0, stdout: '7' }]);
  expect(out).toMatchObject({ status: 1, calls: 1 });
  expect(out.stderr).toContain('keeps this release archive 7 days, not 90');
});

it('fails on a non-numeric retention value', () => {
  const out = runCheck([{ status: 0, stdout: 'null' }]);
  expect(out).toMatchObject({ status: 1, calls: 1 });
  expect(out.stderr).toContain('unexpected retention answer');
});
