import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { KEPT_TAG, workersStore, type KeptPages } from '../src/edge/store';

function memory(): KeptPages {
  const entries = new Map<string, Response>();
  return {
    get: async key => entries.get(key.url)?.clone(),
    put: async (key, value) => { entries.set(key.url, value.clone()); },
    drop: async key => entries.delete(key.url),
    purge: Effect.sync(() => entries.clear()),
  };
}

function cloudflare(): KeptPages {
  const entries = new Map<string, Response>();
  return workersStore({
    match: async key => entries.get(key.url)?.clone(),
    put: async (key, value) => { entries.set(key.url, new Response(await value.arrayBuffer(), value)); },
    delete: async key => entries.delete(key.url),
  }, 'test', async (_, init) => {
    if (init?.body !== JSON.stringify({ tags: [KEPT_TAG] })) return Response.json({ success: false });
    for (const [key, entry] of entries) if (entry.headers.get('Cache-Tag') === KEPT_TAG) entries.delete(key);
    return Response.json({ success: true });
  });
}

for (const make of [memory, cloudflare]) describe(make.name, () => {
  it('isolates encodings and purges pages and release marks together', async () => {
    const store = make();
    const keys = ['page/', 'page-dcz/', 'release', 'warm'].map(path => new Request('https://automancer.uk/.edge-cache/v2/' + path));
    for (const key of keys) {
      expect(await store.get(key)).toBeUndefined();
      await store.put(key, new Response(key.url, { headers: { 'X-Edge-Release': '42' } }));
    }
    await store.drop(keys[0]);
    expect(await store.get(keys[0])).toBeUndefined();
    for (const key of keys.slice(1)) {
      expect(await (await store.get(key))?.text()).toBe(key.url);
      expect((await store.get(key))?.headers.get('X-Edge-Release')).toBe('42');
    }
    await Effect.runPromise(store.purge);
    for (const key of keys) expect(await store.get(key)).toBeUndefined();
  });
});
