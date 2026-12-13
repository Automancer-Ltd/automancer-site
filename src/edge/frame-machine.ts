import { createFSM } from 'xstate/fsm';

// api.js and the parent's request to render can arrive in either order.
// Only the first transition into drawing creates a widget.
const failed = { target: 'failed' } as const;
export const frameMachine = createFSM({
  initial: 'loading',
  states: {
    loading: { on: { loaded: { target: 'loaded' }, render: { target: 'waiting' }, error: failed } },
    waiting: { on: { loaded: { target: 'drawing' }, error: failed } },
    loaded: { on: { render: { target: 'drawing' }, error: failed } },
    drawing: { on: { token: { target: 'ready' }, expired: { target: 'expired' }, error: failed } },
    ready: { on: { expired: { target: 'expired' }, reset: { target: 'drawing' }, error: failed } },
    expired: { on: { token: { target: 'ready' }, reset: { target: 'drawing' }, error: failed } },
    failed: { on: { loaded: { target: 'loaded' }, reset: { target: 'drawing' } } },
  },
});
