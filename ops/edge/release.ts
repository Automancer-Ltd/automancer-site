import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Schema } from 'effect';

export const account = 'd974bcbc49ae64c2675c1ff7f410ba94';
export const zoneId = '4574254c3155f93a8f02aabcf19e00af';
export const production = 'automancer-site-edge';
export const probe = 'automancer-site-edge-probe';
export const compatibilityDate = '2026-11-15';
export const source = 'sha256:' + createHash('sha256').update(readFileSync(new URL('./worker.js', import.meta.url))).digest('hex');

const environment = Schema.Struct({
  CLOUDFLARE_ACCOUNT_ID: Schema.Literal(account),
  CLOUDFLARE_API_TOKEN: Schema.NonEmptyString,
  SITE_EDGE_TARGET: Schema.Literals(['probe', 'closed', 'bootstrap', 'production']),
});
export function configuration(env: NodeJS.ProcessEnv) {
  // Never include environment values in validation errors.
  if (!Schema.is(environment)(env) || !env.CLOUDFLARE_API_TOKEN.trim()) {
    throw new Error('Expected the site account, scoped CLOUDFLARE_API_TOKEN and an explicit SITE_EDGE_TARGET.');
  }
  const target = env.SITE_EDGE_TARGET;
  return {
    target, stage: target === 'production' ? 'production' : 'probe',
    script: target === 'production' ? production : probe,
    secrets: target === 'production' ? ['SENTRY_KEY', 'EDGE_PURGE_TOKEN'] : target === 'bootstrap' ? [] : ['SENTRY_KEY'],
  };
}

export function safePlan(plan: {
  summary: { delete: number; replace: number; orphaned: number };
  resources: ReadonlyArray<{ bindings: ReadonlyArray<{ action: string }> }>;
}) {
  const summary = plan.summary;
  if (summary.delete || summary.replace || summary.orphaned ||
      plan.resources.some(row => row.bindings.some(binding => ['delete', 'replace', 'orphaned'].includes(binding.action)))) {
    throw new Error('Refusing a replacement, deletion or orphaned resource or binding.');
  }
}

// The provider adds these five plain text bindings during reconciliation.
// An unexpected secret must stop the release even if it has a familiar name.
const metadata = new Set([
  'ALCHEMY_CLOUDFLARE_ACCOUNT_ID', 'ALCHEMY_PHASE', 'ALCHEMY_STACK_NAME', 'ALCHEMY_STAGE', 'ALCHEMY_WORKER_NAME',
]);
export function requireBindings(bindings: ReadonlyArray<{ name: string; type: string }>, secrets: readonly string[]) {
  const required = new Map([['EDGE_SOURCE', 'plain_text'], ['ERROR_REPORTS', 'ratelimit']]);
  for (const name of secrets) required.set(name, 'secret_text');
  for (const { name, type } of bindings) {
    if (metadata.has(name) && type === 'plain_text') continue;
    if (required.get(name) !== type) throw new Error('Unexpected Worker binding. Refusing to overwrite it.');
    required.delete(name);
  }
  if (required.size) throw new Error('Missing Worker bindings: ' + [...required.keys()].join(', '));
}
