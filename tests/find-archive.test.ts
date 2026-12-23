// The merge publishes only the archive its own pull request's head built (t42212, t43895).
//
// deploy.yml signs and publishes the `pages-<tree>` archive that ops/ci/find-archive.sh names.
// A pull request from a fork runs the fork's own ci.yml in this repository, and its archives are
// listed beside ours under any name it likes, so a green fork run with the right name must never
// be chosen, however new it is. Nor may another pull request's run here, whose unmerged packages
// ran in CI and could have uploaded under this tree's name. These cases run the script with a stand-in `gh` that answers from
// fixtures, so the jq filters the release relies on are the ones tested.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '..', 'ops', 'ci', 'find-archive.sh');
const REPO = 'Automancer-Ltd/automancer-site';
const REPO_ID = 1168975390;
const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const MERGED = 'd'.repeat(40);

interface Run {
  id: number;
  created: string;
  fork?: boolean;
  built?: string;
  path?: string;
  event?: string;
  conclusion?: string;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Run find-archive.sh against GitHub answers made from `runs`, each of which uploaded pages-<TREE>. */
function find(runs: Run[], tree = TREE, merged = HEAD) {
  const dir = mkdtempSync(join(tmpdir(), 'find-archive-'));
  dirs.push(dir);
  const head = (run: Run) => (run.fork ? { id: 999, full_name: 'someone/automancer-site' } : { id: REPO_ID, full_name: REPO });
  const answers: Record<string, unknown> = {
    [`repos/${REPO}/actions/artifacts?name=pages-${tree}&per_page=30`]: {
      artifacts: runs.map((run) => ({
        name: `pages-${tree}`,
        created_at: run.created,
        expired: false,
        workflow_run: { id: run.id, repository_id: REPO_ID, head_repository_id: head(run).id },
      })),
    },
  };
  for (const run of runs) {
    answers[`repos/${REPO}/actions/runs/${run.id}`] = {
      id: run.id,
      path: run.path ?? '.github/workflows/ci.yml',
      event: run.event ?? 'pull_request',
      conclusion: run.conclusion ?? 'success',
      head_sha: run.built ?? HEAD,
      repository: { id: REPO_ID, full_name: REPO },
      head_repository: head(run),
    };
  }
  writeFileSync(join(dir, 'answers.json'), JSON.stringify(answers));
  writeFileSync(
    join(dir, 'gh'),
    '#!/usr/bin/env bash\n[[ $1 == api ]] || exit 9\njq -e --arg url "$2" \'.[$url]\' "$(dirname "$0")/answers.json"\n',
  );
  chmodSync(join(dir, 'gh'), 0o755);
  const result = spawnSync('bash', [SCRIPT, tree, merged, MERGED], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: REPO, GH_TOKEN: 'unused' },
  });
  return { status: result.status, run: result.stdout.trim(), log: result.stderr };
}

it('takes the newest green ci.yml build from this repository', () => {
  const out = find([
    { id: 1, created: '2026-12-21T07:00:00Z' },
    { id: 2, created: '2026-12-21T07:05:00Z' },
  ]);
  expect(out).toMatchObject({ status: 0, run: '2' });
});

it('never takes a fork pull request\'s archive, even the newest green one', () => {
  const out = find([
    { id: 1, created: '2026-12-21T07:00:00Z' },
    { id: 2, created: '2026-12-21T07:05:00Z', fork: true },
  ]);
  expect(out).toMatchObject({ status: 0, run: '1' });
  expect(out.log).toContain('run 2 was built from someone/automancer-site');
});

it('never takes another pull request\'s archive under the merged tree\'s name', () => {
  const other = 'c'.repeat(40);
  const out = find([
    { id: 1, created: '2026-12-23T07:00:00Z' },
    { id: 2, created: '2026-12-23T07:05:00Z', built: other },
  ]);
  expect(out).toMatchObject({ status: 0, run: '1' });
  expect(out.log).toContain(`run 2 built ${other}, not the merged head`);
  expect(find([{ id: 2, created: '2026-12-23T07:05:00Z', built: other }])).toMatchObject({ status: 1, run: '' });
});

it('takes a manual ci.yml run of the merged commit on main', () => {
  const out = find([{ id: 3, created: '2026-12-23T07:10:00Z', built: MERGED, event: 'workflow_dispatch' }]);
  expect(out).toMatchObject({ status: 0, run: '3' });
});

it('refuses a merged head that is not 40 hex digits', () => {
  expect(find([], TREE, 'main').status).toBe(2);
});

it('publishes nothing when only a fork built the tree', () => {
  const out = find([{ id: 2, created: '2026-12-21T07:05:00Z', fork: true }]);
  expect(out).toMatchObject({ status: 1, run: '' });
  expect(out.log).toContain('No green build of');
});

it('passes over red, foreign-workflow and pushed builds', () => {
  const out = find([
    { id: 1, created: '2026-12-21T07:00:00Z', conclusion: 'failure' },
    { id: 2, created: '2026-12-21T07:01:00Z', path: '.github/workflows/deploy.yml' },
    { id: 3, created: '2026-12-21T07:02:00Z', event: 'push' },
  ]);
  expect(out).toMatchObject({ status: 1, run: '' });
  expect(out.log).toContain('run 1 concluded failure');
  expect(out.log).toContain('run 2 is .github/workflows/deploy.yml');
  expect(out.log).toContain('run 3 was started by push');
});

it('refuses a tree that is not 40 hex digits', () => {
  expect(find([], 'HEAD; rm -rf /').status).toBe(2);
});
