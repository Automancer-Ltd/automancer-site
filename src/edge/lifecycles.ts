import { createEffectActor, createEffectLogic, join, setupEffect } from '@xstate/effect';
import { Effect, Schema } from 'effect';
import { PageStore, type KeptPages } from './store.ts';

// The three operations belong to one request. Only the signed state can
// forward, and no transition replays a POST on timeout or failure.
export function reportLifecycle(
  count: Effect.Effect<boolean>,
  sign: Effect.Effect<Uint8Array<ArrayBuffer> | Response>,
  forward: (bytes: Uint8Array<ArrayBuffer>) => Effect.Effect<Response>,
  limited: () => Response,
) {
  const machine = setupEffect({
    actors: {
      count: createEffectLogic({ effect: () => count }),
      sign: createEffectLogic({ effect: () => sign }),
      forward: createEffectLogic({ schemas: { input: Schema.instanceOf(Uint8Array) },
        effect: ({ input }) => forward(new Uint8Array(input)) }),
    },
  }).createMachine({
    initial: 'counting',
    context: { bytes: new Uint8Array(), response: null as Response | null },
    states: {
      counting: { invoke: { src: 'count', onDone: ({ event }) => event.output
        ? { target: 'counted' } : { target: 'limited' } } },
      counted: { invoke: { src: 'sign', onDone: ({ event }) => event.output instanceof Response
        ? { target: 'refused', context: { response: event.output } }
        : { target: 'signed', context: { bytes: event.output } } } },
      signed: { invoke: { src: 'forward', input: ({ context }) => new Uint8Array(context.bytes),
        onDone: ({ event }) => ({ target: 'forwarded', context: { response: event.output } }) } },
      limited: { type: 'final' },
      refused: { type: 'final' },
      forwarded: { type: 'final' },
    },
    output: ({ context }) => (context.response as Response | null) ?? limited(),
  });
  return Effect.scoped(Effect.gen(function* () {
    return (yield* Effect.orDie(join(yield* createEffectActor(machine)))) as Response;
  }));
}

// A page read and a release hook use the same freshness rules. The hook
// finishes only on Cloudflare's acknowledgement, never on a local eviction.
export const pageMachine = setupEffect({
  schemas: { input: Schema.Union([
    Schema.Struct({ type: Schema.Literal('read'), release: Schema.Number, dated: Schema.Number }),
    Schema.Struct({ type: Schema.Literal('purge') }),
  ]) },
  actors: {
    purge: createEffectLogic({ effect: () => PageStore.use(store => Effect.isSuccess(store.purge)) }),
  },
}).createMachine({
  context: ({ input }) => ({ input }),
  initial: 'checking',
  states: {
    checking: { always: ({ context: { input } }) => input.type === 'purge'
      ? { target: 'purging' }
      : newerRelease(input.release, input.dated) ? { target: 'stale' } : { target: 'fresh' } },
    purging: { invoke: { src: 'purge', onDone: ({ event }) =>
      event.output ? { target: 'purged' } : { target: 'failed' } } },
    fresh: { type: 'final', output: 'fresh' },
    stale: { type: 'final', output: 'stale' },
    purged: { type: 'final', output: 'purged' },
    failed: { type: 'final', output: 'failed' },
  },
});

// Pages servers can date files of one publication a second apart.
export const newerRelease = (at: number, than: number) => at - than > 60_000;

export function purgeRelease(store: KeptPages) {
  return Effect.gen(function* () {
    const actor = yield* createEffectActor(pageMachine, { input: { type: 'purge' } });
    return (yield* Effect.orDie(join(actor))) === 'purged';
  }).pipe(Effect.scoped, Effect.provideService(PageStore, store));
}

// The HTTP actor runs only on the isolated host. It signs the exact inline
// script with CSP after deciding whether a document may be served.
export function frameLifecycle(request: Request, document: Effect.Effect<Response>, refuse: () => Response) {
  const machine = setupEffect({
    actors: { render: createEffectLogic({ effect: () => document }) },
  }).createMachine({
    initial: 'checking',
    context: { response: null as Response | null },
    states: {
      checking: { always: () => {
        const url = new URL(request.url);
        return url.protocol === 'https:' && url.pathname === '/' && !url.search &&
          (request.method === 'GET' || request.method === 'HEAD')
          ? { target: 'rendering' } : { target: 'refused' };
      } },
      rendering: { invoke: { src: 'render', onDone: ({ event }) => ({
        target: 'served', context: { response: event.output },
      }) } },
      refused: { type: 'final' },
      served: { type: 'final' },
    },
    output: ({ context }) => (context.response as Response | null) ?? refuse(),
  });
  return Effect.scoped(Effect.gen(function* () {
    return (yield* Effect.orDie(join(yield* createEffectActor(machine)))) as Response;
  }));
}
