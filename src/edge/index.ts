import { Effect } from 'effect';
import worker from '../../ops/edge/worker.js';

export default {
  fetch(...args: Parameters<typeof worker.fetch>) {
    return Effect.runPromise(Effect.promise(() => worker.fetch(...args)));
  },
};
