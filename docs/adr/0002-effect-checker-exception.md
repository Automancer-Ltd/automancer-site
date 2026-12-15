# ADR 0002: Official Effect checker (`@effect/tsgo`), excepted for now

- **Status:** Accepted (exception: not adopted)
- **Date:** 2026-12-15 (task t37579; approved under t37484, Gandalf, 14 Dec 2026)
- **Context:** `docs/adr/` and `AGENTS.md` ("Stack choices"). The estate starter guide asks for the
  official Effect checker and "tsrs where compatible". Thirteen files import `effect`: `src/edge/`
  (the Worker's Effect code), `tests/edge-lifecycles.test.ts`, `tests/kept-pages.test.ts` and
  `ops/edge/*.ts`.

## Decision

Do not add `@effect/tsgo` to this repository yet. The Effect checker cannot run on the repository's
existing type checker or linter as they are pinned, and with the one configuration that does run it
reports a false error on clean code. The existing check (`pnpm run check`, `pnpm run verify`) is
unchanged. No app, runtime, CI or release change.

## Evidence (trial on 15 Dec 2026, scratch copy, frozen lockfile, install scripts off)

Pin under test: `@effect/tsgo@0.78.0` (published 13 Dec 2026). Repository pins: `tsrs 7.1.0-beta.tsrs5`,
`oxlint ^1.95.0` (resolves to 1.95.0), `typescript ^6.0.3`.

1. **The pinned type checker is refused.** `effect-tsgo tsrs@7.1.0-beta.tsrs5 --noEmit` exits 1:
   "tsrs@7.1.0-beta.tsrs5 is not supported by @effect/tsgo version 0.78.0. Supported versions:
   7.1.0-beta.tsrs7, 7.1.0-rc.1, 7.1.0-rc.3". Without a version, `effect-tsgo tsrs` runs 7.1.0-rc.3,
   a different checker from the one this repository uses.
2. **The pinned linter is refused.** `effect-tsgo oxlint --type-aware` exits 1: "Installed oxlint
   version 1.95.0 is not supported ... supported versions: 1.96.0, 1.97.0".
3. **`effect-tsgo diagnostics` needs a native TypeScript 7** that this repository does not install
   ("Unable to discover an installed typescript binary").
4. **Effect findings need the language-service plugin.** Without `"plugins": [{ "name":
   "@effect/language-service" }]` in `tsconfig.json`, neither `effect-tsgo tsc` nor
   `effect-tsgo tsrs` reports any Effect finding.
5. **Planted fault (caught).** A throwaway file with `Effect.sync(() => 1);` as a bare statement
   and `Effect.fail(new Error(...))` typed `Effect.Effect<number, Error>`. With the plugin on:
   `TS377001 error ... floatingEffect` (exit 1) and `TS377023 warning ... globalErrorInEffectFailure`.
   The stock `tsrs --noEmit` exits 0 on the same file: the existing check misses both.
6. **Control (passes).** A yielded `Effect.gen` with a typed error class: no error and no warning
   (one suggestion, `TS377142`, which is not a failure).
7. **Clean tree, false positive.** With the plugin on, `effect-tsgo tsc` and `effect-tsgo tsrs`
   both report `ops/perf/phone-speculation.mjs(65,29): error TS2304: Cannot find name 'Visit'`.
   The `@typedef` is at line 57 of the same module, at top level. The stock `tsrs` passes that file,
   and `effect-tsgo tsc` without the plugin passes it too. The clean tree otherwise has no findings
   under the stock checker; with the plugin it has five to eight suggestions (for example
   `TS377098` on `Schema.Number` in `ops/edge/inspect.ts`), which are not failures.
8. **Time (warm, same machine, trial tree, three to four runs each):** stock `tsrs --noEmit`
   0.83 to 0.86 s; `effect-tsgo tsrs --noEmit` without the plugin 1.18 s; with the plugin 1.07 to
   3.44 s; `effect-tsgo tsc --noEmit` with the plugin 3.69 to 4.15 s. The ordinary quick check
   (`checkq -- pnpm run check`, warm, clean tree) took 19.4 s before this decision.
9. **Pre-existing:** the pnpm peer-dependency warning about `unenv` also appears on the base tree. It is not
   caused by this trial.

## Against the adoption rules

| Rule | Result |
|---|---|
| Compatible with the existing type checker and strictness | **Fails.** The pinned `tsrs` and `oxlint` are refused. Running the Effect checker would mean changing those tools' versions. |
| No diagnostics lost | Met on findings, but with the plugin the checker adds one false error on clean code (item 7). |
| One Effect checker on the path, no new CI job, no paid service, no app or runtime change | Met. |
| Release path stays inside the 600 s release clock | Met (about 1 to 3 s added to `typecheck:ts`). Not decisive. |

## Consequences

- Effect code is not covered by an Effect-aware check. The `floatingEffect` and global-`Error`
  failures in item 5 are not caught by any check in this repository. Review and tests remain the
  only cover.
- Nothing is changed in the repository's checks, dependencies or CI. Rollback is not needed.
- Re-open this decision when either (a) `@effect/tsgo` accepts the repository's `tsrs` and `oxlint`
  pins, or (b) the repository moves those pins to versions it supports, after a separate decision
  on that upgrade. Re-run the planted-fault proof and the clean-tree check at that point, and
  check item 7 is gone.
