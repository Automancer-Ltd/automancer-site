# automancer-site (`automancer.uk`)

Automancer's public website: static Astro on GitHub Pages behind a Cloudflare edge
Worker. [VISION.md](VISION.md) says what it is for and is read-only.
[GLOSSARY.md](GLOSSARY.md) has the words; [SPEC.md](SPEC.md) and
[HANDOVER.md](HANDOVER.md) help when planning a slice.

Don't change visible wording, layout or design unless asked. Human pages and
machine-readable surfaces must state the same facts, from-prices and commitments.

## Production

A merge to `main` deploys: `deploy.yml` re-verifies, publishes and checks
production. Read [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for deploy, rollback
(`restore.yml`), preview (`ops/preview/deploy-preview.sh <ref> --verify`) and
monitoring. Record the estate-watch `deploy.verify` run (product `site`) in the PR.

The edge Worker is deployed separately, with `ops/edge/deploy.sh` only, and the
release check fails unless production runs `ops/edge/worker.js` at the merged
commit. So deploy a Worker change from its branch before merging it. Time the
`automancer/site:edge-worker` release clock from the Worker promotion step
(omit `instruction_at` unless there is a separate earlier production instruction;
never pass a code task's `created_at`). This matters
most for a change to the security-check frame or its messages, the `/_errors`
tunnel, `OFFSITE_LOCK`, the Permissions-Policy or the compression dictionary,
where the wrong order loses reports or blanks every page.

- Never set `automancer.uk` as the Pages custom domain or point a name at GitHub:
  every page would answer 502.
- Never put a Sentry key in the repository; only the Worker holds one
  (`SENTRY_KEY`).
- Never pass the visitor's `Request` to `fetch()` in the Worker: it forwards their
  IP address, cookies and Referer to GitHub.
- `/privacy/` and `/terms/` wording changes only on Waseem's instruction.

## Commands

Run through `checkq` on auto-vps.

```bash
checkq -- pnpm install --frozen-lockfile
checkq -- pnpm run check      # quick: lint, types, audit of dist/
checkq -- pnpm run verify     # the CI and deploy verdict
checkq -- pnpm run journey    # real-browser visitor journey on dist/
checkq -- pnpm run compare    # screenshot every page against origin/main
pnpm run serve                # dist/ as production serves it
```

`ops/edge/worker.js` is generated: edit `src/edge/`, run `pnpm run edge:build` and
commit both. [verify-site](.agents/skills/verify-site/SKILL.md) covers the journey
and comparison.

Before calling a change done, run `pnpm run dev:sentry`, use the pages you changed,
read `pnpm exec sentry local event list automancer-site --json`, then close with
`pnpm exec sentry local session close automancer-site` (never `daemon stop` on a
shared runner) (t36416).

## Rules the tests only partly show

- No first-party browser storage, no `style` attributes, and no script from another
  origin (Turnstile runs only in the `check.automancer.uk` frame). A new
  third-party request needs its origin added to the policy on purpose.
- Effect and XState serve the edge Worker and the security check; don't ship Effect
  to visitors' browsers.
- A number on a buyer-facing page is a registered claim (copied from automancer-bd
  `data/claims.toml`), a from-price from `src/data/business.ts`, a date or a phase,
  or is named with its reason in `tests/figure-sources.test.ts`. Shrink `UNBACKED`
  there; never add to it.
- A field note's `author` is the person who reviewed it, but its writer is an
  Automancer agent: never name the reviewer as the author in JSON-LD, the API, the
  twin or the feeds.
- Anything `/api/stability.json` promises stays. To remove or rename one, publish
  the replacement, list the old one in `DEPRECATIONS` (`src/data/stability.ts`) and
  remove it at least 90 days after that release.
- An integration that changes `dist/` runs before `precompress()`, or visitors get
  the old bytes.
- Keep the off-site guard the first script in `<head>`, limited to `*.github.io`,
  and serve built pages only through the Worker (`ops/edge/local.mjs`).
- `ops/verify-production.sh`'s `ROUTES` line is parsed by estate-watch; keep its
  shape.
