import { Context, Data, Effect, Schema } from 'effect';

export const KEPT_TAG = 'automancer-site-kept';
export const PURGE_URL = 'https://api.cloudflare.com/client/v4/zones/4574254c3155f93a8f02aabcf19e00af/purge_cache';
export class PurgeFailed extends Data.TaggedError('PurgeFailed') {}

// One exact key per read. Bodies stay streamed, including dictionary copies.
// Local eviction is distinct from a release, which must reach every location.
export interface KeptPages {
  get(key: Request): Promise<Response | undefined>;
  put(key: Request, value: Response): Promise<void>;
  drop(key: Request): Promise<boolean>;
  purge: Effect.Effect<void, PurgeFailed>;
}
export class PageStore extends Context.Service<PageStore, KeptPages>()('site/KeptPages') {}

type LocalCache = {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, value: Response): Promise<void>;
  delete(key: Request): Promise<boolean>;
};

const cleared = Schema.is(Schema.Struct({ success: Schema.Literal(true) }));

export function workersStore(cache?: LocalCache, token?: string, send: typeof fetch = fetch): KeptPages {
  return {
    get: async key => cache?.match(key),
    put: async (key, value) => {
      value.headers.set('Cache-Tag', KEPT_TAG);
      await cache?.put(key, value);
    },
    drop: async key => cache ? cache.delete(key) : false,
    purge: Effect.gen(function* () {
      if (!token) return yield* new PurgeFailed();
      const ok = yield* Effect.tryPromise({
        try: async () => {
          const response = await send(PURGE_URL, {
            method: 'POST', redirect: 'manual',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ tags: [KEPT_TAG] }),
          });
          return response.ok && cleared(await response.json());
        },
        catch: () => new PurgeFailed(),
      });
      if (!ok) return yield* new PurgeFailed();
    }),
  };
}
