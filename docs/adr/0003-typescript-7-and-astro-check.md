# ADR 0003: TypeScript 7.1.2, with a TypeScript 6 copy for the Astro checker

- **Status:** Accepted
- **Date:** 2026-12-19 (task t40537)
- **Context:** Estate-wide move to TypeScript 7.1.2 (Waseem, 18 Dec 2026). The workspace was on
  `typescript ^6.0.3`; TypeScript 7.1 ships a new API (`typescript/sync`, `typescript/async`) and
  no longer ships the old JavaScript compiler API (`ts.sys`, `findConfigFile`,
  `LanguageServiceHost`).

## Decision

- Pin `typescript` at `^7.1.2` (resolves to 7.1.2), following the repository's caret convention.
- Keep one TypeScript 6 copy, `@typescript/typescript6` `^6.0.2` (resolves to 6.0.2, wrapping
  TypeScript 6.0.3), for **Astro's checker only**: `@astrojs/check` 0.9.12,
  `@astrojs/language-server` 2.17.3 and `@volar/*` 2.4.31 still call the old JS compiler API and
  declare `typescript <7` peers. Upstream tracking:
  https://github.com/withastro/roadmap/discussions/1321. No newer `@astrojs/check` or Astro
  release (checked 19 Dec 2026: `@astrojs/check` 0.9.12, Astro 7.5.2) supports the old API on TS 7.
- `pnpm-workspace.yaml` binds that copy to the checker: `packageExtensions` gives
  `@astrojs/check` a `typescript` dependency on `npm:@typescript/typescript6@^6.0.2`, and the
  `@astrojs/check>typescript:peer: "-"` override removes its old peer range. The Volar packages
  inherit the copy from `@astrojs/check`.
- The Astro CLI's `astro check` refuses any project whose root `typescript` is 7 or later, even
  when `@astrojs/check` itself has the TypeScript 6 copy. `pnpm run typecheck` and
  `ops/verify.mjs` run `astro sync` when needed and then `astro-check`, the checker's own CLI,
  which performs the same `@astrojs/check` check.
- `peerDependencyRules.allowedVersions` allows TypeScript 7.1.2 against `capnp-es` 0.0.16's
  optional compiler peer: `@alchemy.run/cloudflare-runtime` imports only `capnp-es`'s runtime
  `Message` export, which does not load TypeScript.
- Not adopted, out of scope for this upgrade and noted as candidates: TypeScript 7.1 content
  mappers (`@astrojs/ts-content-mapper` 0.2.1, experimental) to replace `astro-check` and drop
  the TypeScript 6 copy; import attributes in ambient modules; `es2026` target.

## Consequences

- The workspace's `typescript` is 7.1.2 and its lockfile has no `@typescript/native-preview`
  build; `@typescript/typescript6` 6.0.2 is the one named tool-required TypeScript 6 copy.
- `tsrs` remains the TypeScript type checker on the check path; the Astro checker keeps checking
  `.astro` files with its TypeScript 6 copy, so its diagnostics and coverage are unchanged.
- Remove the copy and the `packageExtensions`/override/`astro-check` switch once Astro supports
  TypeScript 7.1 through a released checker or content mapper, and record that in a later ADR.
