import * as Alchemist from 'alchemy/Alchemist';
import { Effect } from 'effect';
import { inspect } from './inspect.ts';
import stack from '../../alchemy.run.ts';
import { configuration, safePlan, source } from './release.ts';

const config = configuration(process.env);
const operation = process.argv[2];
if (operation !== 'plan' && operation !== 'apply') throw new Error('Expected plan or apply');
await inspect(false);
const run = Effect.gen(function* () {
  const plan = yield* Alchemist.plan({ stack, operation: 'deploy', stage: config.stage, adopt: true });
  console.log(config.script, source);
  for (const row of plan.resources) console.log(row.action, row.fqn, row.bindings.map(b => b.action + ' ' + b.sid));
  safePlan(plan);
  if (config.target !== 'bootstrap' && plan.summary.create) throw new Error('Refusing unexpected resource creation');
  if (operation === 'apply') {
    yield* Alchemist.apply(plan);
    yield* Effect.promise(() => inspect(true));
  }
});
await Effect.runPromise(run.pipe(Effect.provide(Alchemist.layer()), Effect.scoped));
