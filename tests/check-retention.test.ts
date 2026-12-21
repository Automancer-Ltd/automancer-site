// ops/ci/check-retention.sh must wait briefly when GitHub's REST API returns 404 right after
// actions/upload-artifact finalizes (observed twice on dbbcdc7, t42503), while still failing fast
// on other API errors and refusing archives kept shorter than the rollback promise (t41521).
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '..', 'ops', 'ci', 'check-retention.sh');
const REPO = 'Automancer-Ltd/automancer-site';
const ARTIFACT = '17466340933';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runWith(responses: Array<{ status: number; stdout?: string; stderr?: string }>) {
  const dir = mkdtempSync(join(tmpdir(), 'check-retention-'));
  dirs.push(dir);
  const countFile = join(dir, 'calls');
  writeFileSync(countFile, '0');
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(responses));
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api ]] || exit 9
dir="$(dirname "$0")"
n=$(cat "$dir/calls")
echo $(( n + 1 )) > "$dir/calls"
status=$(jq -r --argjson n "$n" '.[$n].status' "$dir/responses.json")
stdout=$(jq -r --argjson n "$n" '.[$n].stdout // ""' "$dir/responses.json")
stderr=$(jq -r --argjson n "$n" '.[$n].stderr // ""' "$dir/responses.json")
if [[ -n "$stdout" ]]; then printf '%s\\n' "$stdout"; fi
if [[ -n "$stderr" ]]; then printf '%s\\n' "$stderr" >&2; fi
exit "$status"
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
      CHECK_RETENTION_RETRY_STEP: '0',
    },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls: Number(readFileSync(countFile, 'utf8').trim()),
  };
}

it('retries HTTP 404 right after upload and accepts a 90-day archive', () => {
  const out = runWith([
    { status: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: 'gh: Not Found (HTTP 404)' },
    { status: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: 'gh: Not Found (HTTP 404)' },
    { status: 0, stdout: '90' },
  ]);
  expect(out.status).toBe(0);
  expect(out.calls).toBe(3);
  expect(out.stdout).toContain(`artifact ${ARTIFACT} is kept 90 days`);
});

it('fails immediately on non-404 API errors', () => {
  const out = runWith([
    { status: 1, stderr: 'gh: Forbidden (HTTP 403)' },
    { status: 0, stdout: '90' },
  ]);
  expect(out.status).toBe(1);
  expect(out.calls).toBe(1);
  expect(out.stderr).toContain('HTTP 403');
});

it('refuses an archive kept shorter than the rollback promise', () => {
  const out = runWith([{ status: 0, stdout: '7' }]);
  expect(out.status).toBe(1);
  expect(out.calls).toBe(1);
  expect(out.stderr).toContain('keeps this release archive 7 days, not 90');
});
