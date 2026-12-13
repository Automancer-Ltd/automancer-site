/**
 * The verifier's contract is read without running the shell (t36200).
 *
 * estate-watch's hosted siteVerify schedule fetches ops/verify-production.sh at the revision
 * production serves and reads its `readonly` constants with a small parser (site-verify.ts
 * parseContract; docs/DEPLOYMENT.md, "Watching production"). That parser only understands quoted
 * literal values, so writing `"Permissions-Policy: ${PAGE_PERMISSIONS}"` made it compare the
 * placeholder text and fail every run even though production sent the right header. These tests
 * read the script the way the monitor does and keep the page and check-frame policies equal to
 * the Worker's own src/edge/permissions.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECK_PERMISSIONS, PAGE_PERMISSIONS } from '../src/edge/permissions';

const script = readFileSync(new URL('../ops/verify-production.sh', import.meta.url), 'utf8');

/** The values of a `readonly NAME=(...)` list, read from its text alone. */
function list(name: string): string[] {
  const body = new RegExp(`^readonly ${name}=\\(([\\s\\S]*?)^\\)`, 'm').exec(script)?.[1];
  expect(body, `readonly ${name}=(...) is not in the shape the hosted monitor reads`).toBeDefined();
  return body!.split(/\s+/).filter(Boolean);
}

/** The quoted entries of `readonly NAME=(...)`, exactly as estate-watch's parseContract reads them. */
function quoted(name: string): string[] {
  const body = new RegExp(`^readonly ${name}=\\(((?:"[^"]*"|'[^']*'|[^)"'])*)\\)`, 'm').exec(script)?.[1];
  expect(body, `readonly ${name}=(...) is not readable without a shell`).toBeDefined();
  return [...body!.matchAll(/"([^"]*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2]!);
}

const denied = list('DENIED_FEATURES');
const kept = list('CHECK_FEATURES');
const page = [...denied.map((feature) => `${feature}=()`), 'clipboard-write=(self)',
  ...kept.map((feature) => `${feature}=(self "https://check.automancer.uk")`)].join(', ');
const frame = [...denied.map((feature) => `${feature}=()`), 'clipboard-write=()',
  ...kept.map((feature) => `${feature}=(self "https://challenges.cloudflare.com")`)].join(', ');
const headers = quoted('SECURITY_HEADERS');
const header = (name: string) => headers.find((entry) => entry.startsWith(`${name}: `))?.slice(name.length + 2);

describe('the verifier contract the hosted siteVerify reads', () => {
  it('sends the same security headers the Worker sends', () => {
    expect(header('Permissions-Policy')).toBe(PAGE_PERMISSIONS);
    expect(header('Permissions-Policy')).toBe(page);
    expect(page).toBe(PAGE_PERMISSIONS);
    expect(frame).toBe(CHECK_PERMISSIONS);
  });

  it('writes values out, not shell placeholders the monitor would compare as text', () => {
    expect(headers.length).toBe(6);
    expect(headers.filter((entry) => entry.includes('${'))).toEqual([]);
  });
});
