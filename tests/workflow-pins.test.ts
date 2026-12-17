// A job that holds more than a read token runs only code pinned by commit (t39715).
//
// A tag such as `@v1` is a name anyone with write access to the action's
// repository, or a leaked token of an app installed there, can move; the next
// run then executes the new code with the job's token. In deploy.yml that token
// publishes the site (`pages: write`), proves the release to the edge Worker
// (`id-token: write`) or starts other workflows (`actions: write`, which could run
// restore.yml and put an older release live). The one exception is Automancer's
// own estate-checks and its tier and disk-ready sub-actions, which every job
// follows by `@v1`, privileged ones included (t39853 (Waseem, 17 Dec 2026):
// estate-checks follows v1 everywhere, with no per-repository exceptions).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const WORKFLOWS = join(import.meta.dirname, '..', '.github', 'workflows');
const PINNED = /@[0-9a-f]{40}(?:\s|$)/;
const ESTATE_V1 = new Set([
  'Automancer-Ltd/estate-checks@v1',
  'Automancer-Ltd/estate-checks/tier@v1',
  'Automancer-Ltd/estate-checks/disk-ready@v1',
]);

interface Job {
  workflow: string;
  id: string;
  lines: string[];
}

/** The lines of a top-level or job-level `permissions:` mapping, or its one-line value. */
function permissionLines(lines: string[], indent: number): string[] | null {
  const at = lines.findIndex((line) => line.startsWith(`${' '.repeat(indent)}permissions:`));
  if (at < 0) return null;
  const inline = lines[at]!.slice(indent + 'permissions:'.length).trim();
  if (inline) return [inline];
  const block: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (line.length - line.trimStart().length <= indent) break;
    block.push(line.trim());
  }
  return block;
}

function jobsOf(workflow: string): { jobs: Job[]; topLines: string[] } {
  const lines = readFileSync(join(WORKFLOWS, workflow), 'utf8').split('\n');
  const start = lines.indexOf('jobs:');
  expect(start, `${workflow} has a top-level jobs: key`).toBeGreaterThan(0);
  const jobs: Job[] = [];
  for (const line of lines.slice(start + 1)) {
    const id = /^ {2}([\w-]+):\s*(?:#.*)?$/.exec(line)?.[1];
    if (id) jobs.push({ workflow, id, lines: [] });
    else jobs.at(-1)?.lines.push(line);
  }
  return { jobs, topLines: lines.slice(0, start) };
}

/** Why a job holds more than a read token, or null when it holds only reads. */
function privilege(job: Job, topLines: string[]): string | null {
  const text = job.lines.join('\n');
  if (/^ {4}environment:/m.test(text)) return 'names an environment';
  if (/secrets(?:\.|\[|\)|:\s*inherit)/.test(text) || /secrets(?:\.|\[|\))/.test(topLines.join('\n'))) {
    return 'reads a secret';
  }
  const permissions = permissionLines(job.lines, 4) ?? permissionLines(topLines, 0);
  if (!permissions) return 'has GitHub\'s default token';
  const writes = permissions.filter((line) => /\bwrite(?:-all)?\b/.test(line));
  return writes.length ? `holds ${writes.join(', ')}` : null;
}

const all = readdirSync(WORKFLOWS)
  .filter((name) => /\.ya?ml$/.test(name))
  .flatMap((workflow) => {
    const { jobs, topLines } = jobsOf(workflow);
    return jobs.map((job) => ({ ...job, why: privilege(job, topLines) }));
  });

it('reads every job that publishes, proves a release or starts a workflow as privileged', () => {
  const privileged = all.filter((job) => job.why).map((job) => `${job.workflow}:${job.id}`);
  expect(privileged).toEqual(expect.arrayContaining([
    'deploy.yml:attest',
    'deploy.yml:deploy',
    'deploy.yml:clear-edge',
    'deploy.yml:clear-edge-again',
    'restore.yml:restore',
    'restore.yml:verify',
  ]));
});

it('runs only commit-pinned actions, or estate-checks at v1, in a job that holds more than a read token', () => {
  const unpinned = all.flatMap((job) => {
    if (!job.why) return [];
    return job.lines
      .map((line) => /^\s*(?:-\s+)?uses:\s*(\S+)/.exec(line)?.[1] ?? null)
      .filter((uses): uses is string => uses !== null && !uses.startsWith('./') && !ESTATE_V1.has(uses))
      .filter((uses) => !(uses.startsWith('docker://') ? /@sha256:[0-9a-f]{64}$/.test(uses) : PINNED.test(`${uses} `)))
      .map((uses) => `${job.workflow}:${job.id} (${job.why}) uses ${uses}`);
  });
  expect(unpinned, 'pin each to its release commit: gh api repos/OWNER/REPO/commits/TAG --jq .sha').toEqual([]);
});
