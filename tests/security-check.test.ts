import { expect, it, vi } from 'vitest';
import { securityCheck } from '../src/scripts/security-check';

it('cancels the old send and consumes a replacement token once', () => {
  let state = securityCheck.initialState;
  const send = (event: Parameters<typeof securityCheck.transition>[1]) => {
    [state] = securityCheck.transition(state, event);
    return state.value;
  };
  const submit = { type: 'submit', resume: vi.fn() } as const;
  expect(send({ type: 'start' })).toBe('loading');
  expect(send(submit)).toBe('waitingLoad');
  expect(send({ type: 'loaded' })).toBe('waiting');
  expect(send({ type: 'edit' })).toBe('ready');
  expect(state.context.resume).toBeNull();
  expect(send({ type: 'token', token: 'first' })).toBe('verified');
  expect(send({ type: 'expired' })).toBe('ready');
  expect(send(submit)).toBe('waiting');
  expect(send({ type: 'timeout' })).toBe('ready');
  expect(send(submit)).toBe('waiting');
  expect(send({ type: 'token', token: 'second' })).toBe('sending');
  expect(send(submit)).toBe('sending');
  expect(send({ type: 'refused' })).toBe('ready');
  expect(state.context.token).toBe('');
});
