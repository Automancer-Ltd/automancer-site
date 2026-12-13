import { Effect } from 'effect';
import { route } from './router.js';
export * from './router.js';

// One runtime boundary per request. Child actors share the request scope.
export default {
  fetch(...args: Parameters<typeof route>) {
    return Effect.runPromise(route(...args));
  },
};
