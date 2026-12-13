import { Effect } from 'effect';
import { expect, it, vi } from 'vitest';
import { initialTransition } from 'xstate';
import { frameMachine } from '../src/edge/frame-machine';
import { frameLifecycle, pageMachine, purgeRelease, reportLifecycle } from '../src/edge/lifecycles';
import { workersStore } from '../src/edge/store';

it('waits for both the parent and script, and never draws twice', () => {
  for (const order of [['render', 'loaded'], ['loaded', 'render']]) {
    let state = frameMachine.initialState;
    const send = (type: string) => {
      [state] = frameMachine.transition(state, { type });
      return state.value;
    };
    expect(send('token')).toBe('loading');
    expect(send(order[0])).not.toBe('drawing');
    expect(send(order[1])).toBe('drawing');
    expect(send('token')).toBe('ready');
    expect(send('render')).toBe('ready');
    expect(send('expired')).toBe('expired');
    expect(send('reset')).toBe('drawing');
    expect(send('error')).toBe('failed');
    expect(send('token')).toBe('failed');
  }
});

it('does not serve an unsigned frame if hashing crashes', async () => {
  const run = frameLifecycle(new Request('https://check.automancer.uk/'), Effect.die('hash failed'), () => new Response());
  await expect(Effect.runPromise(run)).rejects.toBeDefined();
});

it('does not replay a signed event after the forward crashes', async () => {
  const forward = vi.fn(() => Effect.die('forward failed'));
  const run = reportLifecycle(Effect.succeed(true), Effect.succeed(new Uint8Array([1])), forward, () => new Response());
  await expect(Effect.runPromise(run)).rejects.toBeDefined();
  expect(forward).toHaveBeenCalledOnce();
});

it('never confirms an interrupted purge and allows the release to try again', async () => {
  const read = (dated: number) => initialTransition(pageMachine, { type: 'read', release: 100000, dated })[0].value;
  expect(read(99000)).toBe('fresh');
  expect(read(1000)).toBe('stale');
  const send = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ success: true }));
  const store = workersStore(undefined, 'test', send);
  expect(await Effect.runPromise(purgeRelease(store))).toBe(false);
  expect(await Effect.runPromise(purgeRelease(store))).toBe(true);
});

it('returns a secured failure without replaying an unavailable Pages request', async () => {
  const { default: worker } = await import('../ops/edge/worker.js');
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  try {
    const response = await worker.fetch(new Request('https://automancer.uk/api/services.json'));
    expect(response.status).toBe(502);
    expect(response.headers.get('Content-Type')).toContain('application/problem+json');
    expect(response.headers.has('Content-Security-Policy')).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
