import { remoteState } from './ops/edge/state.ts';
import * as Alchemy from 'alchemy';
import * as Cloudflare from '@alchemy.run/cloudflare';
import { Effect } from 'effect';
import { compatibilityDate, configuration, production, source, zoneId } from './ops/edge/release.ts';

const config = configuration(process.env);

// The zone belongs to the estate. Reference its fixed ID, never create or
// destroy it. The probe has its own state and cannot reach any zone resource.
const hosts = [
  ['Apex', 'automancer.uk', 't22925: originless; the Worker serves the site from GitHub Pages'],
  ['Www', 'www.automancer.uk', 't22925: Worker 301s to apex; was DNS-only CNAME waseemilyas.github.io'],
  ['Check', 'check.automancer.uk', 'automancer-site security check frame, Worker automancer-site-edge (t27305)'],
  ['Mail', 'mta-sts.automancer.uk', 'automancer-site MTA-STS policy host, Worker automancer-site-edge (t29449)'],
] as const;
const settings = {
  email_obfuscation: 'off', browser_check: 'off', browser_cache_ttl: 0, nel: { enabled: false },
  security_header: { strictTransportSecurity: {
    enabled: true, maxAge: 15552000, includeSubdomains: false, preload: false, nosniff: true,
  } },
};

export default Alchemy.Stack('AutomancerSiteEdge', {
  providers: Cloudflare.providers(),
  state: remoteState,
}, Effect.gen(function* () {
  if ((yield* Alchemy.Stage) !== config.stage) return yield* Effect.die('Wrong stage for this Worker');
  const worker = yield* Cloudflare.Worker(config.stage === 'production' ? 'Site' : 'Probe', {
    name: config.script, main: './ops/edge/worker.js', bundle: false, rules: [],
    compatibility: { date: compatibilityDate, flags: [] },
    workersDev: { enabled: config.target === 'probe', previewsEnabled: false },
    observability: { enabled: false },
    env: {
      EDGE_SOURCE: source,
      // Cloudflare has no independent rate-limit resource. Its identity
      // is this binding's namespace, retained with the Worker.
      ERROR_REPORTS: Cloudflare.RateLimit('ERROR_REPORTS', {
        namespaceId: '24883', simple: { limit: 10, period: 60 },
      }),
    },
  });
  // Cloudflare keeps the values. Alchemy never holds them in props or state.
  for (const name of config.secrets) {
    yield* worker.bind(name, { bindings: [{ type: 'inherit', name }] });
  }
  if (config.stage === 'production') {
    for (const [id, name, comment] of hosts) {
      yield* Cloudflare.DNS.Record(id + 'Dns', {
        zoneId, name, comment, proxied: true, ttl: 1,
        type: id === 'Www' ? 'CNAME' : 'AAAA', content: id === 'Www' ? 'automancer.uk' : '100::',
      });
      yield* Cloudflare.Workers.WorkerRoute(id + 'Route', { zoneId, pattern: name + '/*', script: production });
    }
    yield* Cloudflare.DNS.Record('MailPolicyId', {
      zoneId, name: '_mta-sts.automancer.uk', type: 'TXT', ttl: 300, proxied: false,
      content: '"v=STSv1; id=ff51927b2dadeafa60cb80d2ea7c3587"',
      comment: 'MTA-STS id, enforce (t34473); testing id was ef698a3c (t29449)',
    });
    for (const [settingId, value] of Object.entries(settings)) {
      yield* Cloudflare.Zone.Setting(settingId, { zoneId, settingId, value });
    }
  }
  return { script: config.script, source };
}).pipe(Alchemy.RemovalPolicy.retain()));
