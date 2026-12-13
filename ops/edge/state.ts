import * as Cloudflare from '@alchemy.run/cloudflare';
import { CredentialsStore } from 'alchemy/Auth/Credentials';
import { State, makeHttpStateStore } from 'alchemy/State';
import { Effect, Layer, Schema } from 'effect';
import { account } from './release.ts';

// t33717: the scoped Cloudflare token cannot exchange a fresh edge preview.
// Alchemy's multi-store cache can be empty even with a valid earlier login.
// Read that login through Alchemy, without copying it or touching other profiles.
// Only a credential for this account AND this exact endpoint is usable.
const login = Schema.Struct({
  accountId: Schema.Literal(account),
  url: Schema.Literal('https://alchemy-state-store.waseem-d97.workers.dev'),
  authToken: Schema.NonEmptyString,
});
export const remoteState = Layer.unwrap(Effect.gen(function* () {
  const credentials = yield* CredentialsStore;
  const existing = yield* credentials.read('default', 'cloudflare-state-store', login).pipe(Effect.orDie);
  if (!existing) return Cloudflare.state({ accountId: account });
  const store = makeHttpStateStore({ id: 'cloudflare-http', ...existing });
  return Layer.effect(State, Effect.map(store, Effect.succeed));
}));
