import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Schema } from 'effect';
import { account, compatibilityDate, configuration, probe, source } from './release.ts';

const settings = Schema.Struct({
  compatibility_date: Schema.String, compatibility_flags: Schema.Array(Schema.String),
  bindings: Schema.Array(Schema.Struct({
    name: Schema.String, type: Schema.String, text: Schema.optional(Schema.String),
    namespace_id: Schema.optional(Schema.String),
    simple: Schema.optional(Schema.Struct({ limit: Schema.Number, period: Schema.Number })),
  })),
});
const config = configuration(process.env);
const endpoint = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts/';
const read = (path: string, script = config.script) => fetch(endpoint + script + path, {
  redirect: 'error', headers: { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_TOKEN },
});

async function version() {
  const response = await read('/deployments');
  const deployments = Schema.Struct({
    result: Schema.Struct({ deployments: Schema.Array(Schema.Struct({
      versions: Schema.Array(Schema.Struct({ version_id: Schema.String, percentage: Schema.Number })),
    })) }),
  });
  const data: unknown = await response.json();
  if (!response.ok || !Schema.is(deployments)(data)) throw new Error('Cannot read Worker deployments');
  const active = data.result.deployments[0]?.versions;
  if (active?.length !== 1 || active[0].percentage !== 100) throw new Error('Expected one active Worker version');
  return active[0].version_id;
}

async function uploaded(script: string) {
  const content = await read('/content/v2', script);
  if (!content.ok) throw new Error('Cannot read Worker content');
  const modules = [...(await content.formData()).values()];
  const file = modules[0];
  if (modules.length !== 1 || !(file instanceof File)) throw new Error('Expected a single Worker module');
  return 'sha256:' + createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex');
}

async function liveSource(url: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const response = await fetch(url, {
      method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5_000),
    }).catch(() => null);
    if (response?.ok && response.headers.get('X-Edge-Source') === source) {
      console.log(url, 'serves', source);
      return;
    }
    await delay(2_000);
  }
  throw new Error(url + ' did not serve the deployed Worker within a minute');
}

export async function inspect(after: boolean) {
  const response = await read('/settings');
  const data: unknown = await response.json();
  if (config.target === 'bootstrap' && !after) {
    if (response.status === 404 && Schema.is(Schema.Struct({
      errors: Schema.Tuple([Schema.Struct({ code: Schema.Literal(10007) })]),
    }))(data)) return;
    throw new Error('Bootstrap is only for an absent probe');
  }
  if (!response.ok || !Schema.is(Schema.Struct({ result: settings }))(data)) throw new Error('Cannot read Worker settings');
  const current = data.result;
  const binding = (name: string) => current.bindings.find(b => b.name === name);
  for (const name of config.secrets) {
    if (binding(name)?.type !== 'secret_text') throw new Error('Missing inherited secret ' + name);
  }
  const expected = new Set([...config.secrets, 'ERROR_REPORTS', 'EDGE_SOURCE']);
  if (current.bindings.some(b => !expected.has(b.name)) || binding('EDGE_SOURCE')?.type !== 'plain_text') {
    throw new Error('Unexpected Worker binding. Refusing to overwrite it.');
  }
  const limit = binding('ERROR_REPORTS');
  if (limit?.type !== 'ratelimit' || limit.namespace_id !== '24883' ||
      limit.simple?.limit !== 10 || limit.simple.period !== 60) throw new Error('Wrong report rate limit');
  if (current.compatibility_date !== compatibilityDate || current.compatibility_flags.length) {
    throw new Error('Unexpected Worker runtime');
  }
  console.log(config.script, after ? 'deployed' : 'rollback', await version());
  if (!after) {
    if (config.stage === 'production' && await uploaded(probe) !== source) {
      throw new Error('Deploy these exact bytes to the probe first');
    }
    return;
  }
  const hash = await uploaded(config.script);
  if (hash !== source || binding('EDGE_SOURCE')?.text !== hash) throw new Error('Uploaded bytes or EDGE_SOURCE differ');
  const subdomain = await read('/subdomain');
  if (!subdomain.ok || !Schema.is(Schema.Struct({ result: Schema.Struct({
    enabled: Schema.Literal(config.target === 'probe'), previews_enabled: Schema.Literal(false),
  }) }))(await subdomain.json())) throw new Error('Unexpected workers.dev exposure');
  if (config.target === 'production') await liveSource('https://automancer.uk/');
  if (config.target === 'probe') await liveSource('https://automancer-site-edge-probe.waseem-d97.workers.dev/');
  console.log('Cloudflare module, source binding, runtime, secrets, rate limit and exposure verified', hash);
}
