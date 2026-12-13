import { expect, it } from 'vitest';
import { account, configuration, requireBindings, safePlan } from '../ops/edge/release';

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

it('allows only plain Alchemy metadata and the exact inherited secrets', () => {
  const base = [{ name: 'EDGE_SOURCE', type: 'plain_text' }, { name: 'ERROR_REPORTS', type: 'ratelimit' }];
  const secrets = ['SENTRY_KEY', 'EDGE_PURGE_TOKEN'];
  const bindings = [...base, ...secrets.map(name => ({ name, type: 'secret_text' }))];
  expect(() => requireBindings(base, secrets)).toThrow();
  expect(() => requireBindings(bindings, secrets)).not.toThrow();
  expect(() => requireBindings([...bindings, { name: 'ALCHEMY_STAGE', type: 'plain_text' }], secrets)).not.toThrow();
  for (const name of ['ALCHEMY_STAGE', 'EXTRA', 'CHECK_PARENT']) {
    expect(() => requireBindings([...bindings, { name, type: 'secret_text' }], secrets)).toThrow();
  }
});
