# Stack audit: Automancer public site onto the rat stack, UI SDK and TanStack Start

Written 12 Dec 2026 (task t35612) against `main` at `bf04e3116e1d93d116e44b1717776cec33229fdf` (merge of release `v2026.12.12.1`, #393). Read-only on product code: this file is the only change.

**Marks.** **(V)** means verified by reading the code, the lockfile or a named document in this checkout on 12 Dec 2026. **(I)** means a judgement, or a fact about a tool this repository has not proven.

## The outcome first

The best version of this site stays a static site. `VISION.md` says so outright: "Not a web application. The moment it needs accounts, sessions or a database, that thing belongs in a different repository." Moving it to TanStack Start would add a server runtime, a client framework and a component kit to a site that has none of those, and would throw away the build-time guarantees the tests hold today (page and twin say the same sentences, every number traces to a claim, no page stores anything). GDP's website stayed on Astro for the same reason, and that is the right call here too.

What the target stack does fit is the one program that runs: the edge Worker. It is 1,922 lines of hand-written JavaScript doing real request work, with four behaviours that have legal and illegal states. That is the migration.

- **Framework: stay on Astro 7, static output.** No Next.js exists here, and none should arrive. (V) for the current state; (I) for the judgement.
- **Hosting of the pages: stay on GitHub Pages.** The apex is originless on purpose, because GitHub could not renew the site's certificate behind Cloudflare's proxy. (V)
- **The edge: rewrite `ops/edge/worker.js` as an Effect program, with XState for the four lifecycles, and declare its Cloudflare resources with Alchemy.** (I)
- **UI kit: do not adopt it.** There is no component library, no raw select, no signed-in screen and no staff surface. The agent bridge and its confirm marks have nowhere to sit. (V)
- **AI assistants: none exists, so none is added.** (V)

Five decisions are Waseem's, one at a time. Each is named again in section 4.

---

## 1. Current stack

### Versions

Resolved versions are from `pnpm-lock.yaml`, read 12 Dec 2026. (V)

| Layer | What | Version | Where |
|---|---|---|---|
| Site framework | Astro, `output: 'static'` | `astro` 7.4.13 | `package.json`, `astro.config.mjs:108` |
| Sitemap | Astro integration | `@astrojs/sitemap` 3.7.6 | `package.json` |
| Content schema | Astro's bundled zod | `astro/zod` (no direct `zod` dependency) | `src/content.config.ts:12` |
| Error reports | Sentry browser SDK, posted to this site's `/_errors` | `@sentry/browser` 11.14.0 | `src/scripts/sentry.ts`, `package.json` |
| HTML parsing | Used by the audit and the edge's local stand-in | `node-html-parser` 9.0.7 | `package.json` |
| Image tooling | Share cards | `sharp` 0.35.6, `resvg-napi` 0.15.0 | `package.json`, `src/lib/og-card.ts` |
| Bundler | Vite, through Astro | `vite` 8.3.8 | `pnpm-lock.yaml` |
| Runtime | Node | `>=26.0.0`; this machine ran v26.13.1 | `package.json` `engines` |
| Types | TypeScript 7, checked with tsrs | `typescript` 7.1.2, `tsrs` 7.1.0-beta.tsrs5; `@typescript/typescript6` 6.0.2 for the Astro check only | `package.json`; `tsconfig.json` extends `astro/tsconfigs/strict` with `checkJs` |
| Lint | oxlint, type-aware, warnings denied, no config file | `oxlint` 1.95.0 | `package.json` `lint` |
| Astro check | Language server check beside the audit, run as `astro-check` on its TypeScript 6 copy | `@astrojs/check` 0.9.12 | `package.json` |
| Tests | Vitest against the built `dist/` | `vitest` 5.1.2, `happy-dom` 21.0.4 | `package.json`, `tests/` |
| Browser tests | Playwright, phone and desktop | `@playwright/test` 1.65.1, `axe-core` 4.14.1 | `package.json`, `tests/journey/` |
| Package manager | pnpm, one-day release quarantine, no trust downgrade | `pnpm` 12.25.1 | `package.json` `packageManager`, `pnpm-workspace.yaml` |
| Node types | Transitive | `@types/node` 26.6.5 | `pnpm-lock.yaml` |
| Effect | none | — | no `effect` in `package.json` or `pnpm-lock.yaml` |
| XState | none | — | no `xstate` in `package.json` or `pnpm-lock.yaml` |
| React / Next.js | none | — | no `react`, `react-dom` or `next` dependency |
| UI SDK | none | — | no `@ui-sdk/*` dependency |
| Alchemy / Wrangler | none | — | the Worker is uploaded by `ops/edge/deploy.sh` through Executor's Cloudflare API |

### Size

| Part | Lines | Files | What it is |
|---|---|---|---|
| `src/` | 9,956 | 94 TypeScript and Astro files | the site: 13 pages, 10 components, 1 layout, 33 build endpoints, 24 content files |
| `ops/` | 9,492 | 39 scripts | the edge Worker, the deploy, the production verifier, the audit |
| `tests/` | 11,369 | 42 test files | the `dist/` audit and the visitor journey |
| `ops/edge/worker.js` | 1,922 | 1 | the only code that runs in production outside the visitor's browser |
| `src/scripts/` | 1,105 | 6 | the only code a visitor's browser runs |
| `src/content/` | — | 24 Markdown files | 4 case studies, 20 field notes |

### How it runs

- **Pages (V).** `astro build` writes a static `dist/`. GitHub Actions `deploy.yml` signs that archive and publishes it with `actions/deploy-pages` to the Pages project `Automancer-Ltd/automancer-site`, which has no custom domain. GitHub serves it at `https://automancer-ltd.github.io/automancer-site/` (`docs/DEPLOYMENT.md`, "The origin").
- **Edge (V).** Cloudflare Worker `automancer-site-edge` (`deploy.json`) sits on the zone `automancer.uk` (`4574254c3155f93a8f02aabcf19e00af`, Cloudflare account `d974bcbc49ae64c2675c1ff7f410ba94`). Routes: `automancer.uk/*`, `www.automancer.uk/*`, `check.automancer.uk/*`, `mta-sts.automancer.uk/*` (`docs/DEPLOYMENT.md`). The apex is an originless proxied `AAAA 100::`; `www` is a proxied `CNAME` to the apex. The Worker fetches every file from the Pages project address and never from `automancer.uk`.
- **Worker runtime (V).** ES module, compatibility date `2026-11-15` (`ops/edge/deploy.sh:25`), uploaded byte for byte through Executor `cloudflare-full-access` by `ops/edge/deploy.sh`. Bindings: secret `SENTRY_KEY`, plain text `EDGE_SOURCE` (SHA-256 of the uploaded source), ratelimit `ERROR_REPORTS` (namespace `24883`, 10 per 60 seconds), and on production only the secret `EDGE_PURGE_TOKEN`. A probe script, `automancer-site-edge-probe`, rehearses a change before it goes live.
- **Deploy of the Worker (V).** Not part of the merge. `deploy.sh` posts a Workers version with `deploy=true`. A change to `worker.js` must be deployed from its branch before the merge, because production verification fails unless the live Worker is `worker.js` at the merged commit (`AGENTS.md`, "Production must run the reviewed Worker").
- **CI (V).** `.github/workflows/ci.yml` job `checks`: estate checks, gitleaks, `pnpm run verify` (oxlint, tsrs, astro check, build, the `dist/` audit), the published-contract check against production, and the Playwright visitor journey on the built `dist/`. `deploy.yml` re-verifies the merged commit, publishes, and `ops/verify-production.sh` checks production serves it. `integrity.yml` re-reads production every 30 minutes against the last signed release.
- **Release window.** None (`docs` carry none; the task says none).

### Data stores

There is no database, and the site is forbidden one. (V)

| Store | What it holds | Where |
|---|---|---|
| The Git repository | every page, price, claim and note | `src/data/business.ts`, `src/data/claims.ts`, `src/content/` |
| GitHub Pages | the built files of each release | `deploy.yml` |
| Cloudflare cache | one data centre's kept HTML, Brotli and dictionary copies, tagged `automancer-site-kept` | `keptPage()`, `KEPT_TAG` in `ops/edge/worker.js` |
| Cloudflare ratelimit | a per-visitor count of error reports | binding `ERROR_REPORTS` |
| The intake API | enquiries, once sent | not this repository: `POST https://api.automancer.uk/api/lead` (`ENDPOINT_URL` in `src/config/site.ts`), owned by automancer-api's Convex `leadIntake.ts` |
| Sentry | browser error events | project `automancer-site`, id `4511769898647632` (`deploy.json` names the monitor; `ops/edge/worker.js:350`) |
| Visitor's browser | nothing first-party | `tests/no-browser-storage.test.ts`; Turnstile's own `cf.turnstile.u` lives on `check.automancer.uk`, disclosed on `/privacy/` |

### What the build publishes

Nine JSON endpoints under `/api/` (`src/data/api.ts`: index, business, services, enquiry, case studies, field notes, claims, pages, releases, stability), plus `/openapi.json`, `/agent.json`, `/llms.txt`, `/llms-full.txt`, two RSS feeds, two JSON feeds, `robots.txt`, `security.txt`, the IndexNow key, three share-card routes and a Markdown twin for every page except `/privacy/` and `/terms/`. All of them are files the build writes. Nothing computes them per request.

---

## 2. Backend modules

The site has no backend in the usual sense. The build is a compiler: it reads typed data and writes files, and the tests check the files. Rating that as a service to migrate would invent a server the vision forbids.

The one runtime module is the edge Worker, so the table rates the behaviours inside it. Marks are 0 (absent), 1 (present but ad hoc), 2 (mostly held), 3 (held the way the target stack asks).

| Module | Lines | Effect | Decode | Store | Lifecycle | Contract | Why |
|---|---|---|---|---|---|---|---|
| Request routing and content negotiation | `respond()`, about 1820–1922 | 0 | 1 | 0 | 0 | 2 | One `fetch` routes five hostnames, methods, Accept and Accept-Encoding. Header parsing is hand-written and tested. No typed failure channel: failures are hand-built `problem()` responses. The behaviour is one function, so there is no second copy to drift. |
| Pages origin fetch | `pagesRequest()`, `fetchPageFile()`, `fromPages()` | 0 | 2 | 0 | 0 | 3 | The forwarded header list is a closed set (`If-None-Match`, `If-Modified-Since`, `Range`, `If-Range`), which is the whole contract: a visitor's IP, cookies and Referer never reach GitHub. `tests/edge-worker.test.ts` holds it. |
| Kept pages | `keptPage()`, `warmRelease()`, `releaseHook()` | 0 | 1 | 1 | 1 | 2 | The cache is used directly, not behind a port. Freshness is a date comparison against `RELEASE_KEY`, not a named state machine. The release hook checks a GitHub OIDC token by hand (`githubClaims()`, `JSON.parse` at lines 678–679) and purges by `KEPT_TAG`. |
| Compression | `brotliCopy()`, `dictionaryCopy()`, `asDictionary()` | 0 | 2 | 1 | 0 | 3 | The `.dcz` copy is served only when `Available-Dictionary` matches the hash the file starts with (`DCZ_MAGIC`, `dczDictionary()`). The rule is tested, including through the Worker. |
| Error tunnel | `errorReport()`, `signedEnvelope()` | 0 | 1 | 1 | 1 | 2 | Reads at most 64 KiB, accepts one exception or one empty diagnostic, signs it with `SENTRY_KEY` and forwards it without the visitor's IP. The envelope is parsed with `JSON.parse` (`envelopeObject()`, line 462) and checked field by field, not decoded by a schema. The ratelimit binding is the store. |
| Security check frame | `securityCheck()`, `checkPolicy()` | 0 | 2 | 0 | 2 | 3 | A frame on its own origin. The parent is checked against `CHECK_PARENT`, the messages are a fixed set, and the frame's own script is a state machine written as a string inside the Worker. |
| MTA-STS | `mtaStsPolicy()`, `mtaStsId()` | 0 | 3 | 0 | 0 | 3 | Serves one fixed policy text and derives the DNS id from its SHA-256. Nothing to decode; the id rule is the contract. |
| Build data | `src/data/**` | 0 | 2 | 0 | 0 | 3 | Typed modules read by pages and by the JSON endpoints, so the two cannot disagree. Schemas are TypeScript types plus Astro's zod for content front matter (`src/content.config.ts`). Not a runtime, so Effect buys nothing here. |

### Lifecycle register

Four behaviours have states where a wrong transition is a bug. None of them is an XState machine.

| Lifecycle | Where | States today | What a wrong transition costs |
|---|---|---|---|
| Contact form security check | `src/scripts/contact-form.ts:256`, `turnstileState` | `idle`, `loading`, `loaded`, `ready`, `failed`, plus the token and the submit latch, all as loose variables | a visitor sends with no token, sends twice, or is told the check failed when it merely stalled (the 10-second timer at line 337) |
| Security check frame | the script embedded by `securityCheck()` in `ops/edge/worker.js` (the `message` listener near line 1625) | `loaded`, `token`, `expired`, `error`, posted to the parent only | a forged parent reads the token, or the form waits forever |
| Error report | `errorReport()`, lines 540–646 | counted, oversized, unsigned, signed, forwarded, refused | one request becomes many Sentry events, or a report is silently dropped |
| Kept page versus release | `keptPage()` with `RELEASE_KEY`, and `releaseHook()` | fresh, stale (dated before the newest release this data centre has seen), purged | a visitor keeps seeing the previous release after a deploy, which `integrity.yml` already has to forgive on the first read |

The enquiry itself has no lifecycle here. The site posts it once and shows either the confirmation or one of six allowlisted sentences (`LEAD_ERROR_COPY` in `src/config/site.ts`). The intake API owns everything after that.

### What "done" looks like for these

- One Effect service per row of the table, each failure a typed error (`BadOrigin`, `StaleRelease`, `ReportTooLarge`, `UnsignedReport`, `FrameRefused`) rather than a status code chosen at the call site.
- Decode the release-hook token, the Sentry envelope and the frame messages with Schema. The two `JSON.parse` calls in the Worker (lines 462 and 678) are the whole of the untyped input.
- One store port for the kept-page cache, with the same contract test against an in-memory fake and against the Workers Cache API. The ratelimit binding stays a platform binding; it is a counter, not a store worth porting.
- The four lifecycles become XState machines. The form's machine runs in the browser, so it stays a small machine without Effect actors; the other three run in the Worker and get `@xstate/effect` actors.
- The Worker's contract is the behaviour `tests/edge-worker.test.ts` and `ops/verify-production.sh` already pin down. The rewrite keeps those tests byte-faithful: same headers, same status codes, same bodies.

---

## 3. Frontend inventory

There is a UI, and it is server-rendered HTML plus six small scripts. It is not an application UI.

| Thing | What exists | Count |
|---|---|---|
| Component library | none. Ten Astro components (`src/components/`) and one layout (`src/layouts/BaseLayout.astro`), all rendered at build time | 11 files |
| Pages | `/`, `/services/`, `/work/`, `/work/<slug>/`, `/field-notes/`, `/field-notes/<slug>/`, `/about/`, `/contact/`, `/releases/`, `/developers/`, `/privacy/`, `/terms/`, and the 404 | 13 Astro files |
| Hand-rolled interactive widgets | the contact form (`src/scripts/contact-form.ts`, 504 lines), the phone menu, scroll reveals, the article contents marker and the FAQ disclosure (`src/scripts/main.ts`, 235 lines), the copy-command buttons (`src/scripts/copy-command.ts`, 40 lines) | 3 scripts |
| Raw selects | none. The form picks a service with radio buttons (`src/pages/contact.astro:115`) and uses a native `<details>` for the optional fields | 0 |
| Network calls in views | two, both in `src/scripts/contact-form.ts`: an `OPTIONS` to warm the intake API (line 360) and the `POST` that sends the enquiry (line 437). `src/scripts/prefetch.ts:79` fetches same-origin pages to warm them. Nothing else calls the network | 3 call sites |
| Browser storage | none first-party, and a test fails the build if any appears | `tests/no-browser-storage.test.ts` |
| Signed-in screens | none. No accounts, no sessions, no staff surface | — |
| Styling | one stylesheet, no Tailwind, no `style` attribute anywhere (`tests/csp.test.ts`, `style-src-attr 'none'`) | — |

### How it would sit on the UI kit

It would not. The kit's value is shared controls, overlay behaviour, form state and an agent bridge on staff screens. This site has one form, built from native elements, whose behaviour is pinned by the visitor journey and by `tests/enquiry-contract.test.ts` (the page and `/api/enquiry.json` state the same fields, limits and steps). Rebuilding it from `@ui-sdk/react` means adopting React and TanStack Start first, which section 4 declines.

The one script worth a machine is the contact form's security check, and section 2 already puts that machine in the browser bundle as it stands, not inside a React tree.

---

## 4. The moves, and the decisions

### Framework

**Recommendation: stay on Astro, static output. Do not move to TanStack Start.**

TanStack Start is the right framework for a web app. This is not one, and `VISION.md` says the moment it becomes one it belongs in another repository. A server runtime would also break the property the whole audit rests on: what production serves is exactly the signed archive `deploy.yml` built, byte for byte (`ops/verify-release-bytes.mjs`, `integrity.yml`). A rendered-per-request site has no such archive.

No Next.js is in use, so the "no Next.js anywhere" rule is already met and the plan keeps it that way.

**Decision D1, for Waseem.** Keep the public site on Astro, or move it to TanStack Start anyway. Recommended: keep it on Astro.

### Hosting of the pages

**Recommendation: stay on GitHub Pages behind the Worker.**

The apex is originless because GitHub cannot renew a Pages certificate while Cloudflare proxies the name (`docs/DEPLOYMENT.md`, "The origin": a missed renewal would have answered 526 on every page). GitHub Pages also gives the signed, immutable archive the rollback uses: `restore.yml` republishes an earlier release's archive with nothing built or installed. A Workers static asset, an R2 bucket or any host that renders would give that up for no gain this site can use.

**Decision D2, for Waseem.** Keep GitHub Pages as the origin, or move the files to Cloudflare (Workers static assets or R2). Recommended: keep GitHub Pages.

### The edge Worker

**Recommendation: rewrite it as an Effect program and declare its Cloudflare resources with Alchemy.**

This is the part the target stack is for. The Worker is the only runtime, it has grown to 1,922 lines, and its guarantees (which headers reach GitHub, which bytes are served, which reports are signed) are exactly the kind a typed failure channel and a schema hold better than JSDoc plus tests alone. The tests stay: `tests/edge-worker.test.ts` already drives the Worker as a module, so it can drive an Effect-backed module the same way.

Alchemy replaces `ops/edge/deploy.sh`'s hand-built API call and the resources that today exist only because someone made them: the two Worker scripts, the four routes, the ratelimit namespace, the DNS records and the zone settings the verifier depends on (`email_obfuscation` off, `browser_check` off, `nel` off, HSTS). Stateful resources (the ratelimit namespace, the zone, the secrets) take a retain policy. The plan is inspected before any apply, and the existing rule stands: rehearse on `automancer-site-edge-probe` first.

Alchemy is the one new tool, and this repository has not run it before. (I)

**Decision D3, for Waseem.** Rewrite the edge Worker onto Effect and XState, with Alchemy owning its Cloudflare resources, or leave the Worker as it is. Recommended: rewrite it.

### The UI kit

**Recommendation: do not adopt it.**

Nothing here is shared with another app's UI, and there is no staff screen for an agent bridge to attach to. Adopting the kit drags in React, which drags in TanStack Start, which is D1.

**Decision D4, for Waseem.** Confirm the site does not adopt the UI kit or the agent bridge. Recommended: do not adopt them.

### Data

**Recommendation: no data move.**

The repository is the store, by design: no lead database, no analytics, no accounts. Enquiries already go to automancer-api, and that service is out of this audit's scope. Adding a database here would break `VISION.md` directly.

**Decision D5, for Waseem.** Confirm the site grows no database and keeps posting enquiries to automancer-api. Recommended: confirm.

---

## 5. Work packages

One branch, `migration/edge`, merging to `main` once. The site keeps shipping from `main` the whole time, because none of this changes a page. S is under a day, M a few days, L over a week. Sizes are a judgement. (I)

| # | Package | Size | What it delivers |
|---|---|---|---|
| E1 | Effect skeleton beside the Worker | S | Add Effect 4 and `@xstate/effect` pinned exactly. One `src/edge/` module exports the same `fetch` shape `ops/edge/worker.js` exports, delegating to the current file, so the deploy and the tests do not change yet. |
| E2 | Schema for the two untyped inputs | M | Decode the release-hook's GitHub OIDC claims and the Sentry envelope with Schema, replacing `JSON.parse` at `worker.js:462` and `:678`. The typed errors replace the hand-built refusals. `tests/edge-worker.test.ts` stays green unchanged. |
| E3 | Kept-page store port | M | A port with `get`, `put` and `purge`, bounded reads, contract-tested against an in-memory fake and a fake of the Workers Cache API. `keptPage()` and `releaseHook()` move behind it. |
| E4 | The three Worker lifecycles | L | XState machines for the error report, the kept page against the release, and the security check frame, each with sequence tests for the legal transitions and the crash cases. `@xstate/effect` actors for the Sentry forward and the cache purge. |
| E5 | The contact form's machine | M | Replace `turnstileState` and its latch with one XState machine inside `src/scripts/contact-form.ts`. The machine definition is shared with the tests; the bundle gains no React. The visitor journey's form tests pass unchanged. |
| E6 | Alchemy for the Cloudflare resources | L | `alchemy.run.ts` declares the two Worker scripts, the four routes, the ratelimit namespace, the DNS records and the zone settings, every stateful resource retained. The plan is diffed against production and applied to the probe first. `ops/edge/deploy.sh` remains until E7, so there is always a way to ship the Worker. |
| E7 | Cut the Worker over | M | The Effect program becomes the uploaded module. `EDGE_SOURCE` still hashes the uploaded bytes. Production verification, the probe matrix and the visitor journey pass against the probe before the production script changes. `deploy.sh` becomes a thin caller of the Alchemy apply, or goes. |
| E8 | One release | S | Merge `migration/edge` to `main` once. Deploy the Worker from the branch first, as the current rule requires, then merge. No page changes, so the signed archive differs only by the build stamp. |

E1 through E5 can land one at a time behind the current deploy. E6 is rehearsed on the probe and never applied to production until E7. The branch merges once, at E8, only because the packages share the new dependencies; each package keeps `main` releasable on its own until E7.

Nothing is deferred. There is no second phase for TanStack Start, the UI kit or a database, because sections 3 and 4 conclude those are the wrong outcome rather than a later one.

---

## 6. Risks, as requirements

These are conditions the work has to meet. None of them is a reason to do less of it.

| # | Requirement | How E-packages meet it |
|---|---|---|
| R1 | The live Worker must keep answering every request the current one answers, with the same bytes. `integrity.yml` fails a release whose body differs from the signed archive. | E2, E3 and E4 keep `tests/edge-worker.test.ts` and the 28-question probe matrix (`ops/edge/probe-matrix.mjs`) green at each step. E7 runs both against the probe before touching production. |
| R2 | A visitor's IP, cookies and Referer must never reach GitHub. | The closed header list in `pagesRequest()` moves into the Pages-fetch service as a schema of allowed headers, and the existing test keeps checking the outgoing request. |
| R3 | The Worker is deployed from the branch before the merge, and `X-Edge-Source` must equal the SHA-256 of the bytes uploaded. | E7 keeps `EDGE_SOURCE` and `check_edge_source`. Alchemy does not change that order. |
| R4 | Rollback stays what it is today: deploy the previous Worker version, and republish the previous signed archive. No rebuild. | E6 retains every stateful resource, and E7 leaves the previous version in place. The Alchemy plan is read before every apply, and a delete or replace of the ratelimit namespace, the zone or a secret stops the apply. |
| R5 | The security check frame must never be able to read the form, and only `https://automancer.uk` may frame it. | E4's frame machine keeps `checkPolicy()` and the fixed message set. `tests/csp.test.ts` and the journey's security spec run unchanged. |
| R6 | An error report stays one signed event per counted request, at most 64 KiB, with no visitor IP. | E2's schema rejects a batch, and E4's machine has no transition from one request to several events. `check_error_tunnel_signs` keeps covering it. |
| R7 | A kept page dated before the newest release is fetched again, and a release purges every kept copy at every data centre. | E3's port and E4's machine own that comparison. `check_release_hook` keeps refusing a caller without the workflow's signed token. |
| R8 | No page starts storing anything, calling a new origin, or shipping a `style` attribute. | The migration adds no browser dependency beyond `@xstate/effect`'s machine runtime in E5. The no-storage, CSP and contrast audits run on every package. |
| R9 | Alchemy must not be able to delete the zone, the ratelimit namespace or a secret because a shell variable was missing. | E6 validates every required variable before planning, and retains stateful resources. The first apply happens to the probe script, whose zone records are not the production ones. |
| R10 | The enquiry path keeps working throughout, including its refusal and outage copy. | E5 changes only the state handling in `contact-form.ts`. The journey's validation, send, refusal and outage tests are the gate. The intake API is untouched. |

---

## Decisions Waseem must make

1. **D1.** Keep the public site on Astro. Recommended: yes.
2. **D2.** Keep GitHub Pages as the origin behind the Worker. Recommended: yes.
3. **D3.** Rewrite the edge Worker onto Effect and XState, and let Alchemy own its Cloudflare resources. Recommended: yes.
4. **D4.** Do not adopt the UI kit or the agent bridge. Recommended: do not.
5. **D5.** Add no database, and keep sending enquiries to automancer-api. Recommended: confirm.
