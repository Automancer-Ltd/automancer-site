import { setup, types } from 'xstate/fsm';

type Resume = (token: string | null) => void;
type Empty = Record<never, never>;
const clear = { token: '', resume: null };
const failed = { target: 'failed', context: clear } as const;
const ready = { target: 'ready', context: clear } as const;
const loading = { target: 'loading', context: clear } as const;

// Only a validated draft can enter a waiting state. An edit drops the
// continuation. A later token can then be used only by a new Send.
export const securityCheck = setup({
  schemas: {
    context: types<{ token: string; resume: Resume | null }>(),
    events: {
      start: types<Empty>(), loaded: types<Empty>(), render: types<Empty>(), expired: types<Empty>(),
      token: types<{ token: string }>(), error: types<Empty>(), retry: types<Empty>(),
      submit: types<{ resume: Resume }>(), edit: types<Empty>(), timeout: types<Empty>(),
      refused: types<Empty>(), sent: types<Empty>(),
    },
  },
}).createFSM({
  initial: 'idle',
  context: clear,
  states: {
    idle: { on: { start: loading, error: failed } },
    loading: { on: {
      loaded: { target: 'loaded' }, error: failed,
      submit: ({ event }) => ({ target: 'waitingLoad', context: { resume: event.resume } }),
    } },
    waitingLoad: { on: { loaded: { target: 'waiting' }, edit: loading, timeout: loading, error: failed } },
    loaded: { on: {
      render: ready, error: failed,
      token: ({ event }) => ({ target: 'verified', context: { token: event.token } }),
    } },
    ready: { on: {
      token: ({ event }) => ({ target: 'verified', context: { token: event.token } }),
      submit: ({ event }) => ({ target: 'waiting', context: { resume: event.resume } }),
      error: failed,
    } },
    waiting: { on: {
      token: ({ event }) => ({ target: 'sending', context: { token: event.token, resume: null } }),
      edit: ready, timeout: ready, error: failed,
    } },
    verified: { on: { expired: ready, submit: { target: 'sending' }, error: failed } },
    sending: { on: { refused: ready, sent: { target: 'sent', context: clear } } },
    failed: { on: { loaded: { target: 'loaded' }, retry: { target: 'idle' } } },
    sent: {},
  },
});
