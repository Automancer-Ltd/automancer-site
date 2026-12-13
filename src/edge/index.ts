import { Effect } from 'effect';
import worker from './router.js';
export * from './router.js';

export default {
  fetch(...args: Parameters<typeof worker.fetch>) {
    return Effect.runPromise(Effect.promise(() => worker.fetch(...args)));
  },
};
