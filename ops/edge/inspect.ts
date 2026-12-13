import { createHash } from 'node:crypto';
import { Schema } from 'effect';
import { account, compatibilityDate, configuration, source } from './release.ts';

const settings = Schema.Struct({
  compatibility_date: Schema.String, compatibility_flags: Schema.Array(Schema.String),
  bindings: Schema.Array(Schema.Struct({
    name: Schema.String, type: Schema.String, text: Schema.optional(Schema.String),
    namespace_id: Schema.optional(Schema.String),
    simple: Schema.optional(Schema.Struct({ limit: Schema.Number, period: Schema.Number })),
  })),
});
const config = configuration(process.env);
const endpoint = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts/' + config.script;
const read = (path: string) => fetch(endpoint + path, {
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
  const limit = binding('ERROR_REPORTS');
  if (limit?.type !== 'ratelimit' || limit.namespace_id !== '24883' ||
      limit.simple?.limit !== 10 || limit.simple.period !== 60) throw new Error('Wrong report rate limit');
  if (current.compatibility_date !== compatibilityDate || current.compatibility_flags.length) {
    throw new Error('Unexpected Worker runtime');
  }
  console.log(config.script, after ? 'deployed' : 'rollback', await version());
  if (!after) return;
  const content = await read('/content/v2');
  const modules = [...(await content.formData()).values()];
  const file = modules[0];
  if (!content.ok || modules.length !== 1 || !(file instanceof File)) throw new Error('Expected a single Worker module');
  const hash = 'sha256:' + createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex');
  if (hash !== source || binding('EDGE_SOURCE')?.text !== hash) throw new Error('Uploaded bytes or EDGE_SOURCE differ');
  const subdomain = await read('/subdomain');
  if (!subdomain.ok || !Schema.is(Schema.Struct({ result: Schema.Struct({
    enabled: Schema.Literal(config.target === 'probe'), previews_enabled: Schema.Literal(false),
  }) }))(await subdomain.json())) throw new Error('Unexpected workers.dev exposure');
  console.log('Cloudflare module, source binding, runtime, secrets, rate limit and exposure verified', hash);
}
