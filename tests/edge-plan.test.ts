import { expect, it } from 'vitest';
import { account, configuration, safePlan } from '../ops/edge/release';

it('never derives a smaller deployment from a missing or incorrect variable', () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: 'test', SITE_EDGE_TARGET: 'production' };
  for (const key of Object.keys(env)) {
    expect(() => configuration({ ...env, [key]: undefined })).toThrow();
    expect(() => configuration({ ...env, [key]: ' ' })).toThrow();
  }
  expect(configuration(env).secrets).toEqual(['SENTRY_KEY', 'EDGE_PURGE_TOKEN']);
  expect(configuration({ ...env, SITE_EDGE_TARGET: 'closed' }).stage).toBe('probe');
});

it('refuses removal even when only a binding disappears', () => {
  const summary = { replace: 0, delete: 0, orphaned: 0 };
  for (const field of Object.keys(summary)) {
    expect(() => safePlan({ summary: { ...summary, [field]: 1 }, resources: [] })).toThrow();
  }
  for (const action of Object.keys(summary)) {
    expect(() => safePlan({ summary, resources: [{ bindings: [{ action }] }] })).toThrow();
  }
});
