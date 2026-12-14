/**
 * Build provenance (tests/support/build-env.ts): `check`, `test` and the
 * visitor journey reuse dist/ only while it is provably this tree's audit
 * build. Reusing a stale build, a plain `pnpm run build`, or one made with
 * other monitoring settings would audit bytes the change did not make — a
 * green check for the wrong site (t36716).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TEST_SENTRY_DSN, auditBuildProblem, recordAuditBuild } from './build-env';

const BUILT = new Date('2026-12-14T09:00:00.000Z');
const LATER = new Date('2026-12-14T10:00:00.000Z');
const OTHER_DSN = 'https://public@other.invalid/2';
const roots: string[] = [];

/** A checkout-shaped root with a built dist/index.html dated BUILT. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'automancer-build-env-'));
  roots.push(root);
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist', 'index.html'), '<html></html>');
  utimesSync(join(root, 'dist', 'index.html'), BUILT, BUILT);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('the audit build a quick check may reuse', () => {
  it('refuses a root with no dist/', () => {
    const root = mkdtempSync(join(tmpdir(), 'automancer-build-env-'));
    roots.push(root);
    expect(auditBuildProblem(root, {})).toBe('there is no dist/');
  });

  it('refuses a build with no record, even when it is newer than every input', () => {
    expect(auditBuildProblem(fixture(), {})).toBe('dist/ was not built with the audit settings (no record of that build)');
  });

  it('accepts a recorded build and refuses one with an input written afterwards', () => {
    const root = fixture();
    recordAuditBuild(root, {});
    expect(auditBuildProblem(root, {})).toBeNull();

    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'changed.ts'), 'export {};');
    utimesSync(join(root, 'src', 'changed.ts'), LATER, LATER);
    utimesSync(join(root, 'src'), BUILT, BUILT);
    expect(auditBuildProblem(root, {})).toBe('src changed after dist/ was built');
  });

  it('refuses a dist/ rebuilt after its record, as a plain build leaves it', () => {
    const root = fixture();
    recordAuditBuild(root, {});
    utimesSync(join(root, 'dist', 'index.html'), LATER, LATER);
    expect(auditBuildProblem(root, {})).toBe('dist/ was rebuilt after its audit build');
  });

  it('refuses a build recorded with other monitoring settings', () => {
    const root = fixture();
    recordAuditBuild(root, { PUBLIC_AUT_SENTRY_WEB_DSN: OTHER_DSN });
    expect(auditBuildProblem(root, {})).toBe('dist/ was built with other monitoring settings than the audit uses');
    expect(auditBuildProblem(root, { PUBLIC_AUT_SENTRY_WEB_DSN: OTHER_DSN })).toBeNull();
  });

  it('records a hash, never the monitoring destination itself', () => {
    const root = fixture();
    recordAuditBuild(root, {});
    const record = readFileSync(join(root, 'node_modules', '.cache', 'automancer-site', 'audit-build.json'), 'utf8');
    expect(record).not.toContain(TEST_SENTRY_DSN);
  });
});
