#!/usr/bin/env bash
#
# ops/verify-production.sh — assert that the deployed site actually SERVES.
#
# A green actions/deploy-pages only proves GitHub accepted the artifact. This
# script checks production itself, the way a visitor / crawler / AI agent
# meets it: pages answer 200, unknown paths are a REAL 404 (not a soft 404),
# llms.txt and the sitemap exist, the agent manifest and security.txt answer
# at their non-dot paths (GitHub Pages does not serve dot-prefixed paths —
# measured 2026-08-22, when /.well-known/* 404'd live while every dist/-only
# check stayed green), the legal footer anchor is on the homepage, and the
# TLS certificate is valid and not about to expire. Both
# .github/workflows/deploy.yml (the deploy job's last step) and
# the auto-vps production-verifier timer call
# THIS script — the checks exist once so the callers can never drift apart.
#
# Every check retries transiently: Pages can lag a few seconds behind a fresh
# deploy, and a monitor that cries wolf gets muted. Each check polls for up
# to DEADLINE_SECS before failing — bounded, never unlimited.
#
# Exit codes: 0 all checks passed; 1 at least one check failed;
# 64 bad arguments (nothing was probed).
#
set -euo pipefail

# --- the contract under test -------------------------------------------
# Every page is checked, not a hand-kept list: the page set is read from the
# served sitemap and /api/pages.json (check_published_pages), so a new case
# study, field note or static page is verified live the moment it ships.
# ROUTES is only the floor: core pages that must stay listed in the sitemap,
# so a deploy that quietly drops one from both inventories still fails.
# Keep its name and shape: estate-watch's siteVerify (site-verify.ts
# parseContract) reads it and probes each route on its 30-minute schedule.
readonly ROUTES=("/" "/services" "/work" "/field-notes" "/about" "/contact" "/privacy" "/terms" "/developers" "/releases")
readonly PAGES_INDEX_PATH="/api/pages.json"
readonly PAGE_PROBE_PARALLEL=8     # concurrent page requests in check_published_pages
readonly LLMS_PATH="/llms.txt"
readonly SITEMAP_PATH="/sitemap-index.xml"
# The agent manifest and RFC 9116 security.txt are served at NON-DOT paths:
# GitHub Pages does not serve dot-prefixed paths, so the /.well-known/
# locations build fine and 404 live. These checks exist because exactly that
# shipped: green CI, green deploy, dead URLs that llms.txt advertised.
readonly AGENT_MANIFEST_PATH="/agent.json"
readonly SECURITY_TXT_PATH="/security.txt"
# Standard-location copies. The Pages upload dropped dot-paths until 22 Oct 2026,
# so production checks they are really served (a dist/ test cannot see that).
readonly WELL_KNOWN_PATHS=("/.well-known/security.txt" "/.well-known/agent.json" "/.well-known/ard.json" "/.well-known/api-catalog")
# Permissions-Policy (src/edge/permissions.ts, t36162): every browser feature is named. Pages
# refuse DENIED_FEATURES, keep the clipboard for themselves and CHECK_FEATURES for themselves and
# the security check frame; that frame refuses the clipboard too and passes CHECK_FEATURES to
# Cloudflare's widget alone. Same order as the Worker, so the header is compared exactly.
readonly DENIED_FEATURES=(
  accelerometer autoplay bluetooth camera captured-surface-control ch-device-memory ch-downlink ch-dpr ch-ect
  ch-prefers-color-scheme ch-prefers-reduced-motion ch-prefers-reduced-transparency ch-rtt
  ch-ua-arch ch-ua-bitness ch-ua-form-factors ch-ua-full-version ch-ua-full-version-list
  ch-ua-model ch-ua-platform-version ch-ua-wow64 ch-viewport-height ch-viewport-width ch-width
  clipboard-read compute-pressure cross-origin-isolated deferred-fetch digital-credentials-create
  digital-credentials-get display-capture encrypted-media focus-without-user-activation fullscreen
  geolocation gyroscope hid identity-credentials-get idle-detection keyboard-map language-detector
  language-model local-fonts local-network local-network-access loopback-network magnetometer
  microphone midi on-device-speech-recognition otp-credentials payment publickey-credentials-create
  publickey-credentials-get screen-wake-lock serial speaker-selection summarizer sync-xhr
  translator unload usb web-app-installation window-management xr-spatial-tracking
)
readonly CHECK_FEATURES=(
  aria-notify ch-save-data ch-ua ch-ua-high-entropy-values ch-ua-mobile ch-ua-platform
  deferred-fetch-minimal gamepad media-playback-while-not-visible picture-in-picture
  private-state-token-issuance private-state-token-redemption storage-access
)
# permissions_policy <keep-origin> <self-feature>... — the policy the Worker builds.
permissions_policy() {
  local origin=$1 feature out=()
  shift
  for feature in "${DENIED_FEATURES[@]}"; do out+=("${feature}=()"); done
  for feature in "$@"; do out+=("${feature}"); done
  for feature in "${CHECK_FEATURES[@]}"; do out+=("${feature}=(self \"${origin}\")"); done
  local IFS=$'\x1f' joined
  joined="${out[*]}"
  printf '%s' "${joined//$'\x1f'/, }"
}
PAGE_PERMISSIONS=$(permissions_policy https://check.automancer.uk 'clipboard-write=(self)')
CHECK_PERMISSIONS=$(permissions_policy https://challenges.cloudflare.com 'clipboard-write=()')
readonly PAGE_PERMISSIONS CHECK_PERMISSIONS
# Sent by the edge Worker (ops/edge/worker.js SECURITY_HEADERS) on every
# response; HSTS matches the automancer.uk zone security_header setting
# (t15574). Read back on a page, its Markdown twin and a 404, exact values.
#
# The Permissions-Policy value is written out in full, rather than
# "${PAGE_PERMISSIONS}", because the hosted siteVerify schedule reads this
# block without running the shell (docs/DEPLOYMENT.md, Watching production): a
# placeholder would be compared as literal text and fail every run. The guard
# below the array keeps the literal equal to PAGE_PERMISSIONS, and
# tests/permissions.test.ts keeps that equal to src/edge/permissions.ts.
readonly SECURITY_HEADERS=(
  "Strict-Transport-Security: max-age=15552000"
  "X-Content-Type-Options: nosniff"
  "Referrer-Policy: no-referrer"
  "Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
  'Permissions-Policy: accelerometer=(), autoplay=(), bluetooth=(), camera=(), captured-surface-control=(), ch-device-memory=(), ch-downlink=(), ch-dpr=(), ch-ect=(), ch-prefers-color-scheme=(), ch-prefers-reduced-motion=(), ch-prefers-reduced-transparency=(), ch-rtt=(), ch-ua-arch=(), ch-ua-bitness=(), ch-ua-form-factors=(), ch-ua-full-version=(), ch-ua-full-version-list=(), ch-ua-model=(), ch-ua-platform-version=(), ch-ua-wow64=(), ch-viewport-height=(), ch-viewport-width=(), ch-width=(), clipboard-read=(), compute-pressure=(), cross-origin-isolated=(), deferred-fetch=(), digital-credentials-create=(), digital-credentials-get=(), display-capture=(), encrypted-media=(), focus-without-user-activation=(), fullscreen=(), geolocation=(), gyroscope=(), hid=(), identity-credentials-get=(), idle-detection=(), keyboard-map=(), language-detector=(), language-model=(), local-fonts=(), local-network=(), local-network-access=(), loopback-network=(), magnetometer=(), microphone=(), midi=(), on-device-speech-recognition=(), otp-credentials=(), payment=(), publickey-credentials-create=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), speaker-selection=(), summarizer=(), sync-xhr=(), translator=(), unload=(), usb=(), web-app-installation=(), window-management=(), xr-spatial-tracking=(), clipboard-write=(self), aria-notify=(self "https://check.automancer.uk"), ch-save-data=(self "https://check.automancer.uk"), ch-ua=(self "https://check.automancer.uk"), ch-ua-high-entropy-values=(self "https://check.automancer.uk"), ch-ua-mobile=(self "https://check.automancer.uk"), ch-ua-platform=(self "https://check.automancer.uk"), deferred-fetch-minimal=(self "https://check.automancer.uk"), gamepad=(self "https://check.automancer.uk"), media-playback-while-not-visible=(self "https://check.automancer.uk"), picture-in-picture=(self "https://check.automancer.uk"), private-state-token-issuance=(self "https://check.automancer.uk"), private-state-token-redemption=(self "https://check.automancer.uk"), storage-access=(self "https://check.automancer.uk")'
  "Cross-Origin-Opener-Policy: same-origin"
)
# A shell-free reader (estate-watch) sees only the literal above; fail loudly here if it and the
# Worker's lists ever drift apart.
[[ ${SECURITY_HEADERS[4]} == "Permissions-Policy: ${PAGE_PERMISSIONS}" ]] || {
  printf 'SECURITY_HEADERS[4] is not "Permissions-Policy: ${PAGE_PERMISSIONS}"; the literal and the lists above disagree\n' >&2
  exit 1
}
# Never sent: each tells the visitor's browser to post reports to a server for
# days after the visit, outside the page's CSP (Cloudflare's zone setting
# "nel" added the first two to every response until t22383). The Worker
# strips them; this fails if any comes back, from the zone or the origin.
readonly EDGE_PROBE='https://automancer-site-edge-probe.waseem-d97.workers.dev'
readonly REPORTING_HEADERS=("NEL" "Report-To" "Reporting-Endpoints")
# The site's domains that send and receive no mail (automancer.co.uk only
# redirects to automancer.uk). Each must refuse forged mail in its name: a
# null MX (RFC 7505), SPF "v=spf1 -all" and DMARC p=reject with no weaker sp=
# (t21934). Without them anyone could send "From: accounts@automancer.co.uk"
# and receivers had no policy telling them to refuse it. Read over DNS over
# HTTPS (DOH_URL), so it works where port 53 is blocked.
readonly NO_MAIL_DOMAINS=("automancer.co.uk")
# The site's domains and the certificate authorities that may issue for them
# (t25293). Until then neither published CAA, so every publicly trusted CA
# could issue a certificate for automancer.uk or any name under it, and one
# mis-issuance anywhere could impersonate the site. Each domain now publishes
# CAA "issue" for the CAs Cloudflare's certificate packs use (CAA_REQUIRED:
# Universal SSL is Let's Encrypt with an SSL.com backup, the per-host advanced
# certificates are Google Trust Services); Cloudflare's DNS adds its own other
# issuers to the answer (CAA_ALLOWED). A CAA answer is only trusted when it is
# DNSSEC-signed, so the resolver must report it authenticated (AD).
readonly CAA_DOMAINS=("automancer.uk" "automancer.co.uk")
readonly CAA_REQUIRED=("letsencrypt.org" "pki.goog" "ssl.com")
readonly CAA_ALLOWED=("letsencrypt.org" "pki.goog" "ssl.com" "digicert.com" "comodoca.com" "sectigo.com")
# The site's names. None may resolve to a GitHub Pages address or a github.io
# name (t22925): the Pages site has no custom domain since then, so GitHub
# would let anyone's Pages site claim a name that still pointed there. Both
# are proxied to the edge Worker, which reads the files from the Pages project
# address. Read over DNS over HTTPS, like NO_MAIL_DOMAINS.
readonly SITE_NAMES=("automancer.uk" "www.automancer.uk")
# www.automancer.uk answers one 301 to the same path and query on the apex,
# from the Worker (so with its security headers). WWW_URL is a variable only
# so --self-test can point it at its fixture.
WWW_URL='https://www.automancer.uk'
# The contact form's security check frame (t27305): Cloudflare's script runs
# only there, on its own host, framed by automancer.uk alone. CHECK_URL is a
# variable only so --self-test can point it at its fixture.
CHECK_URL='https://check.automancer.uk'
# Mail to automancer.uk must use TLS (t29449). The domain publishes an MTA-STS
# policy (RFC 8461) from the edge Worker's own host and a TLS-RPT address (RFC
# 8460): the policy answers 200 as text/plain at its exact path, its mode is
# testing or enforce, the TXT id is the one ops/edge/worker.js derives from the
# served text (mtaStsId), every live MX matches an mx line, and reports have
# somewhere to go. MTA_STS_URL is a variable only so --self-test can point it
# at its fixture.
readonly MAIL_DOMAIN='automancer.uk'
MTA_STS_URL='https://mta-sts.automancer.uk'
readonly WWW_PROBE='/services/?ref=www%20check'
# automancer.co.uk and its www only redirect to automancer.uk (a Cloudflare
# redirect rule on their own zone; docs/DEPLOYMENT.md › automancer.co.uk). Plain
# HTTP must first go to HTTPS on the SAME name, and only HTTPS goes on to the
# apex, keeping the path and query: a browser ignores HSTS sent over HTTP, so a
# redirect straight from http://automancer.co.uk to automancer.uk never let it
# store this domain's HSTS, and every typed visit started in the clear (t23673).
# The HTTPS hop carries the zone's HSTS: at least a year, with includeSubDomains.
# The bases are variables only so --self-test can point them at its fixture.
readonly REDIRECT_DOMAINS=("automancer.co.uk" "www.automancer.co.uk")
readonly REDIRECT_PROBE='/contact/?service=check%20redirect'
REDIRECT_HTTP_BASE='http://'
REDIRECT_HTTPS_BASE='https://'
readonly REDIRECT_HSTS_MIN_AGE=31536000
# The stability & deprecation policy. Checked for SHAPE, not just for a 200:
# a promise an agent cannot trust is worse than no promise, and any old JSON
# would pass a parse-only check.
readonly STABILITY_POLICY_PATH="/api/stability.json"
# Structural, not marketing copy: the company registration line from the
# site footer (src/components/Footer.astro ← src/data/business.ts). Marketing
# wording changes; the registered company number does not.
readonly HOMEPAGE_ANCHOR="Company No. 17060907"
# The start of the lock every built page carries for its GitHub Pages copy (ops/edge/worker.js
# OFFSITE_LOCK, t23484). The edge Worker takes it out; a page served with it is drawn blank.
readonly OFFSITE_LOCK_MARK='<style>body>*{display:none!important}'
# MEASURED 2026-08-22, not estimated. The live certificate is Let's Encrypt,
# 89-day lifetime, and LE renews at ~1/3 life remaining (~29 days out). So the
# threshold must sit BELOW 29 or it fires on every renewal cycle. 21 does, and
# it surfaces a FAILED renewal within about a week instead of sitting silent
# for a fortnight, which a 14-day threshold would have done.
readonly TLS_MIN_DAYS=21
# Expected destination of production errors. Sourced from the Sentry org
# catalogue (org slug `automancer`, EU region, project slug `automancer-site`)
# via a read-only Executor call on 2026-08-31 — NOT from
# vars.PUBLIC_AUT_SENTRY_WEB_DSN. That CI variable is the DSN the build
# inlines; this constant is which project those events must land in. A DSN
# for any other project in the same org, a rotated key on a project nobody
# watches, or a DSN that merely looks like an ingest URL, fails this check.
#
# What this cannot catch: a PR that updates BOTH this constant and the CI
# DSN to a new project together. That changes the intent in two places at
# once and the check would agree with itself. It also cannot catch an alert
# rule that does not actually page anyone.
readonly EXPECTED_SENTRY_PROJECT_ID='4511769898647632'
readonly EXPECTED_SENTRY_PROJECT_SLUG='automancer-site'
# Where that project takes reports (ops/edge/worker.js SENTRY_INGEST); --self-test
# points it at its fixture.
SENTRY_INGEST_URL='https://o4511673494732800.ingest.de.sentry.io'

# MEASURED: Pages deploys tonight completed in 36-47s end to end. This is a
# BACKSTOP against a hung request, not the check itself — the check is the
# assertion, and it retries until it passes or this budget runs out. Sized at
# roughly 2x the observed worst case.
readonly DEADLINE_SECS=90          # per-check retry budget before declaring failure
readonly POLL_INTERVAL_SECS=5
readonly HTTP_TIMEOUT_SECS=15      # per-request curl timeout
readonly MAX_REDIRECTS=5           # e.g. /services -> /services/ (GitHub Pages trailing slash)

BASE_URL=''
HOST=''       # hostname only (for TLS SNI)
HOST_PORT=''  # hostname[:port]
EXPECTED_REVISION='' # seven-character revision served in the homepage proof strip
# The edge Worker this revision ships (t25749). With --expected-revision on production,
# check_edge_source requires the live Worker to name this file's SHA-256 (X-Edge-Source,
# bound by ops/edge/deploy.sh). The deploy job's checkout is the revision it verifies.
EDGE_WORKER_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/edge/worker.js"
readonly EDGE_SOURCE_HEADER='X-Edge-Source'
PREVIEW_MODE=0         # --preview: invert the Sentry assertion for a non-production target
DOH_URL='https://cloudflare-dns.com/dns-query'  # JSON DNS-over-HTTPS resolver; --self-test points it at its fixture

FAILED_CHECKS=()

# --self-test state (see self_test below); empty when not self-testing.
SELF_TEST_FAILURES=()
declare -A SELF_TEST_DIRECTIONS=() SELF_TEST_CHECKS=()
SELFTEST_SERVER_PID=''   # PID of the local fixture server, killed by cleanup
SELFTEST_SCENARIO=''     # scenario file the fixture server reloads per request

# --- scratch-file lifecycle ----------------------------------------------
# ALL scratch files live in ONE directory, created up front and removed as a
# unit by the trap below on EVERY exit path: clean exit, check failures,
# SIGINT, SIGTERM. Being killed by a signal is a NORMAL death for this
# script — CI wraps it in `timeout` and workflow timeout-minutes — so
# "clean up on the way out" cannot live in individual functions: most temp
# files are created inside COMMAND SUBSTITUTIONS (out=$(need_tmp)), where
# an `exit` kills only the subshell and the run carries on regardless. The
# parent owns the one directory name, and the trap reaches it from anywhere.
# When a signal arrives mid-request, bash runs the trap once the in-flight
# command returns — bounded by HTTP_TIMEOUT_SECS/POLL_INTERVAL_SECS.
RUN_TMP_DIR=''
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  [[ -z $SELFTEST_SERVER_PID ]] || kill "$SELFTEST_SERVER_PID" 2>/dev/null
  [[ -z $RUN_TMP_DIR ]] || rm -rf -- "$RUN_TMP_DIR"
  return "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ! RUN_TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/verify-production.XXXXXXXXXX" 2>/dev/null) || [[ -z $RUN_TMP_DIR ]]; then
  printf '\nFATAL: cannot create a temporary directory in %s.\n' "${TMPDIR:-/tmp}" >&2
  printf 'This is a problem with THIS MACHINE, not with any site — nothing has been checked.\n' >&2
  printf 'Check free space AND free inodes (bytes can be plentiful while inodes are gone):\n' >&2
  printf '  df -h %s\n  df -i %s\n' "${TMPDIR:-/tmp}" "${TMPDIR:-/tmp}" >&2
  exit 3
fi

log() { printf '%s\n' "$*"; }

usage() {
  cat >&2 <<'EOF'
Usage: ops/verify-production.sh <base-url>
       ops/verify-production.sh --expected-revision <7-or-40-char-sha> <base-url>
       ops/verify-production.sh --preview [--expected-revision <sha>] <base-url>
       ops/verify-production.sh --self-test
       ops/verify-production.sh --assert-sentry-bundle <js-file>

Verify that a deployed Automancer site serves correctly: every page in the
sitemap and /api/pages.json and each page's Markdown twin (200, no redirect,
right content type), real 404s, llms.txt, sitemap XML, agent.json +
security.txt at their non-dot paths, the published stability & deprecation policy
(/api/stability.json), homepage footer anchor, TLS certificate, Sentry DSN
for the expected project (not merely "a" Sentry project), and the edge
Worker's security headers on a page, its Markdown twin and a 404.

--expected-revision is for the post-deploy gate. It also requires the
homepage proof strip to serve the first seven characters of the supplied
Git SHA. The assertion uses the same bounded 90-second retry window as the
other checks so a normal Pages rollout can finish without paging forever.

--preview is for the non-production preview target (docs/DEPLOYMENT.md).
It runs every check above except the Sentry one, which it inverts: a
preview build is deliberately built WITHOUT PUBLIC_AUT_SENTRY_WEB_DSN, so
the assertion is that the served bundle carries NO Sentry ingest DSN. A
preview that reports into the production Sentry project is a failure here,
because a rehearsal must not consume the production error budget.

--self-test proves the checker itself can still fail AND pass: it drives
each independently-failable assertion against an isolated local fixture on
127.0.0.1 (never production) and asserts both failing and passing directions.

--assert-sentry-bundle runs only the Sentry project assertion against a
local JavaScript file (a fixture or a copy of a bundle). It never prints
a DSN. Used to prove the check against bytes that are not production.

<base-url> must be a BARE https origin:
  - https scheme is required (the check suite includes TLS certificate
    validation, which is impossible over http);
  - no trailing slash — route paths are appended directly, so a trailing
    slash would produce broken URLs like https://example.com//services;
  - no path, query string, fragment, userinfo or whitespace;
  - hostname of the form example.com, optionally with :port.

Examples:
  ops/verify-production.sh https://automancer.uk         # production
  ops/verify-production.sh --expected-revision "$GITHUB_SHA" https://automancer.uk
  ops/verify-production.sh https://preview.example.org   # a preview deploy
  ops/verify-production.sh --preview --expected-revision "$SHA" https://a-preview-host
  ops/verify-production.sh --self-test                   # the checker checks itself
  ops/verify-production.sh --assert-sentry-bundle ./bundle.js  # local bundle only
EOF
}

validate_expected_revision() {
  local supplied=$1
  if [[ ! $supplied =~ ^([0-9a-fA-F]{7}|[0-9a-fA-F]{40})$ ]]; then
    arg_error "expected revision must be exactly 7 or 40 hexadecimal characters (got \"$supplied\")"
  fi
  EXPECTED_REVISION=${supplied:0:7}
  EXPECTED_REVISION=${EXPECTED_REVISION,,}
}

arg_error() {
  printf '\nERROR: %s\n\n' "$*" >&2
  usage >&2
  exit 64
}

validate_base_url() {
  if [[ $# -ne 1 ]]; then
    arg_error "expected exactly 1 argument (the base URL), got $#"
  fi
  BASE_URL=$1
  [[ -n "$BASE_URL" ]] || arg_error "base URL is empty"
  case "$BASE_URL" in
    https://*) : ;;
    *) arg_error "base URL must start with https:// (got \"$BASE_URL\") — http would silently skip the certificate checks" ;;
  esac
  case "$BASE_URL" in
    */) arg_error "base URL must not end with \"/\" (got \"$BASE_URL\") — routes are appended directly and a trailing slash yields double slashes" ;;
  esac
  HOST_PORT=${BASE_URL#https://}
  case "$HOST_PORT" in
    '') arg_error "base URL has an empty hostname" ;;
    */*) arg_error "base URL must be a bare origin — no path after the hostname (got \"$BASE_URL\")" ;;
    *'?'*) arg_error "base URL must not contain a query string (got \"$BASE_URL\")" ;;
    *'#'*) arg_error "base URL must not contain a fragment (got \"$BASE_URL\")" ;;
    *@*) arg_error "base URL must not contain userinfo (got \"$BASE_URL\")" ;;
    *[[:space:]]*) arg_error "base URL must not contain whitespace (got \"$BASE_URL\")" ;;
  esac
  if [[ ! "$HOST_PORT" =~ ^[A-Za-z0-9._-]+(:[0-9]{1,5})?$ ]]; then
    arg_error "hostname looks malformed: \"$HOST_PORT\" (expected e.g. automancer.uk or staging.automancer.uk:8443)"
  fi
  HOST=${HOST_PORT%%:*}
  [[ -n "$HOST" ]] || arg_error "base URL has an empty hostname"
}

curl_exit_hint() {
  case $1 in
    6)  echo "DNS lookup failed for the hostname" ;;
    7)  echo "connection refused" ;;
    22) echo "server returned an unrepresentable HTTP error" ;;
    28) echo "request timed out after ${HTTP_TIMEOUT_SECS}s" ;;
    35) echo "TLS handshake failed" ;;
    47) echo "redirect chain exceeded ${MAX_REDIRECTS} hops (possible redirect loop)" ;;
    56) echo "connection dropped mid-response" ;;
    60) echo "TLS certificate verification failed (expired, self-signed or wrong host)" ;;
    *)  echo "curl exited with code $1 (see curl man page)" ;;
  esac
}

# need_tmp — print the path of a fresh scratch file INSIDE $RUN_TMP_DIR, or
# abort the whole run with a clear cause.
#
# Why files go inside the run directory rather than straight into /tmp:
# they are created inside command substitutions (out=$(need_tmp)), so no
# function can be trusted to clean up after itself — an `exit` there kills
# only the subshell. Cleanup belongs to the parent's EXIT/INT/TERM trap,
# which removes $RUN_TMP_DIR as a unit (see the lifecycle block above).
#
# Why this is not just `mktemp`: if the temp filesystem is out of space or
# inodes, a bare mktemp returns empty, every redirection then fails, and curl
# is blamed for it. The script goes on to report "page / answers 200 — gave up
# after 90s" about a site that is perfectly healthy — a false production
# incident, arrived at by retrying a condition that retrying cannot fix.
# Verified against a real /tmp inode exhaustion on the build box, 2026-08-22.
need_tmp() {
  local f
  if ! f=$(mktemp "${RUN_TMP_DIR}/tmp.XXXXXXXX" 2>/dev/null) || [[ -z $f ]]; then
    printf '\nFATAL: cannot create a temporary file in %s.\n' "$RUN_TMP_DIR" >&2
    printf 'This is a problem with THIS MACHINE, not with %s — the site has not been checked.\n' "$BASE_URL" >&2
    printf 'Check free space and free inodes:  df -h %s ; df -i %s\n' "${TMPDIR:-/tmp}" "${TMPDIR:-/tmp}" >&2
    exit 3
  fi
  printf '%s' "$f"
}

# probe_status <url> <expected-final-status>
# Follows redirects (bounded), asserts the FINAL status. Prints one line:
# a success summary on success, or a diagnosis naming URL, expected and
# actual on failure. Return 0 only when the expectation held.
probe_status() {
  local url=$1 expected=$2
  local out err meta rc code rest hops effective
  out=$(need_tmp) err=$(need_tmp)
  rc=0
  curl -sS -L --max-redirs "$MAX_REDIRECTS" --max-time "$HTTP_TIMEOUT_SECS" \
    -o /dev/null -w '%{http_code}|%{num_redirects}|%{url_effective}' \
    "$url" >"$out" 2>"$err" || rc=$?
  if (( rc != 0 )); then
    printf 'GET %s did not complete: %s (%s)\n' \
      "$url" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
    rm -f "$out" "$err"
    return 1
  fi
  meta=$(cat "$out")
  rm -f "$out" "$err"
  code=${meta%%|*}; rest=${meta#*|}; hops=${rest%%|*}; effective=${rest#*|}
  if [[ "$code" != "$expected" ]]; then
    if [[ "$expected" == "404" && "$code" == "200" ]]; then
      printf 'GET %s returned HTTP 200 where a REAL 404 is required — soft 404: search engines and AI agents will index a page that does not exist\n' "$url"
    else
      printf 'GET %s returned HTTP %s, expected HTTP %s (followed %s redirect(s), finally landed on %s)\n' \
        "$url" "$code" "$expected" "$hops" "$effective"
    fi
    return 1
  fi
  if (( hops > 0 )); then
    printf 'GET %s -> %s (via %s redirect(s) to %s)\n' "$url" "$code" "$hops" "$effective"
  else
    printf 'GET %s -> %s\n' "$url" "$code"
  fi
}

# fetch_body <url> — writes the response body to BODY_FILE on success,
# asserts final status 200. Prints a diagnosis on failure.
BODY_FILE=''
fetch_body() {
  local url=$1
  local out err meta rc code
  out=$(need_tmp) err=$(need_tmp)
  BODY_FILE=$(need_tmp)
  rc=0
  curl -sS -L --max-redirs "$MAX_REDIRECTS" --max-time "$HTTP_TIMEOUT_SECS" \
    -o "$BODY_FILE" -w '%{http_code}' \
    "$url" >"$out" 2>"$err" || rc=$?
  if (( rc != 0 )); then
    printf 'GET %s did not complete: %s (%s)\n' \
      "$url" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
    rm -f "$out" "$err" "$BODY_FILE"
    return 1
  fi
  meta=$(cat "$out")
  rm -f "$out" "$err"
  code=$meta
  if [[ "$code" != "200" ]]; then
    printf 'GET %s returned HTTP %s, expected HTTP 200 (body was %s bytes)\n' \
      "$url" "$code" "$(wc -c <"$BODY_FILE")"
    rm -f "$BODY_FILE"
    return 1
  fi
}

# poll_check <label> <function> [args...] — retry one check until it passes
# or DEADLINE_SECS elapse. Every WAIT line carries the current diagnosis so
# "still deploying" never looks like a hard failure, and the final FAIL line
# repeats the last observed state verbatim. A check always gets a second
# attempt: check_api_surface makes ~10 sequential requests, so one attempt
# stalled on 15s timeouts could spend the whole budget and fail unretried
# (t7527, 30 Oct 2026, while auto-vps itself was starved).
poll_check() {
  local label=$1 fn=$2
  shift 2
  local detail='' deadline=$((SECONDS + DEADLINE_SECS)) attempts=0
  while true; do
    attempts=$((attempts + 1))
    if detail=$("$fn" "$@"); then
      log "PASS  $label"
      log "      $detail"
      return 0
    fi
    if (( SECONDS >= deadline && attempts >= 2 )); then
      log "FAIL  $label — gave up after ${DEADLINE_SECS}s of retries. Last observed state:"
      log "      $detail"
      FAILED_CHECKS+=("$label")
      return 1
    fi
    log "WAIT  $label — retrying (budget ${DEADLINE_SECS}s): $detail"
    sleep "$POLL_INTERVAL_SECS"
  done
}

# check_published_pages — every page the site publishes, and each page's
# Markdown twin, answers 200 at its listed URL with no redirect hop and the
# content type it promises (pages text/html, twins text/markdown).
#
# The page set is read from what production SERVES: every <loc> in the
# sitemap's child sitemaps plus every url/markdownUrl in /api/pages.json, the
# two inventories /api/stability.json promises "keep resolving". Listed URLs
# are canonical, so a redirect is a failure: a crawler or agent following the
# list must land on the page itself. Each URL's path is fetched from BASE_URL,
# so a preview or the self-test never reaches production. The two inventories
# must also agree (pages.json lists nothing the sitemap omits), and every
# ROUTES page must stay in the sitemap.
check_published_pages() {
  local index="${BASE_URL}${SITEMAP_PATH}" pages_url="${BASE_URL}${PAGES_INDEX_PATH}"
  local children child files=() plan cfg out err line code hops ctype url kind want bad=() n_pages=0 n_twins=0
  fetch_body "$index" || return 1
  if ! children=$(sitemap_child_paths "$BODY_FILE" 2>&1); then
    printf 'GET %s returned HTTP 200 but is not a sitemap index: %s\n' "$index" "$(printf '%s' "$children" | tr -d '\n')"
    rm -f "$BODY_FILE"
    return 1
  fi
  rm -f "$BODY_FILE"
  for child in $children; do
    fetch_body "${BASE_URL}${child}" || return 1
    files+=("$BODY_FILE")
  done
  fetch_body "$pages_url" || return 1
  if ! plan=$(python3 - "$BODY_FILE" "${ROUTES[*]}" "${files[@]}" 2>&1 <<'PY'
import json, sys, xml.etree.ElementTree as ET
from urllib.parse import urlparse

pages_file = sys.argv[1]
core = [r if r.endswith("/") else r + "/" for r in sys.argv[2].split()]
sitemap = []
for f in sys.argv[3:]:
    try:
        root = ET.parse(f).getroot()
    except Exception as exc:
        sys.exit(f"a child sitemap is not XML: {exc}")
    for loc in root.iter():
        if loc.tag.rsplit("}", 1)[-1] == "loc" and loc.text:
            sitemap.append(urlparse(loc.text.strip()).path)
if not sitemap:
    sys.exit("the sitemap lists no pages")
try:
    doc = json.load(open(pages_file, encoding="utf-8"))
    pages = doc["pages"]
    assert isinstance(pages, list) and pages
except Exception:
    sys.exit("/api/pages.json is not the page index (no pages[])")
listed, twins = [], []
for p in pages:
    if not isinstance(p, dict) or not isinstance(p.get("url"), str):
        sys.exit("/api/pages.json has a page with no url")
    listed.append(urlparse(p["url"]).path)
    if p.get("markdownUrl"):
        twins.append(urlparse(p["markdownUrl"]).path)
extra = sorted(set(listed) - set(sitemap))
if extra:
    sys.exit(f"/api/pages.json lists {len(extra)} page(s) the sitemap does not: {', '.join(extra[:5])}")
missing = [r for r in core if r not in sitemap]
if missing:
    sys.exit(f"core page(s) no longer in the sitemap: {', '.join(missing)}")
for path in dict.fromkeys(sitemap + listed):
    print("page", path)
for path in dict.fromkeys(twins):
    print("twin", path)
PY
  ); then
    printf 'the published page inventories are not usable: %s\n' "$(printf '%s' "$plan" | tail -1)"
    rm -f "$BODY_FILE" "${files[@]}"
    return 1
  fi
  rm -f "$BODY_FILE" "${files[@]}"

  # One curl process fetches every URL, PAGE_PROBE_PARALLEL at a time, and
  # writes one "<code>|<redirects>|<url>|<content-type>" line per URL.
  cfg=$(need_tmp) out=$(need_tmp) err=$(need_tmp)
  while read -r kind url; do
    printf 'url = "%s%s"\noutput = "/dev/null"\n' "$BASE_URL" "$url" >>"$cfg"
  done <<<"$plan"
  curl -sS -Z --parallel-max "$PAGE_PROBE_PARALLEL" --max-time "$HTTP_TIMEOUT_SECS" \
    -w '%{http_code}|%{num_redirects}|%{url}|%{content_type}\n' -K "$cfg" >"$out" 2>"$err" || true
  declare -A seen=()
  while IFS='|' read -r code hops url ctype; do
    ctype=${ctype%%;*}
    seen[$url]="$code $hops ${ctype:-none}"
  done <"$out"
  while read -r kind url; do
    want='text/html'; [[ $kind == twin ]] && want='text/markdown'
    read -r code hops ctype <<<"${seen[${BASE_URL}${url}]:-000 0 none}"
    if [[ $code != 200 || $hops != 0 || $ctype != "$want" ]]; then
      bad+=("${url} -> HTTP ${code}, ${ctype:-no content type}")
    fi
    if [[ $kind == page ]]; then n_pages=$((n_pages + 1)); else n_twins=$((n_twins + 1)); fi
  done <<<"$plan"
  rm -f "$cfg" "$out" "$err"
  if (( ${#bad[@]} > 0 )); then
    printf '%d of %d published URL(s) do not answer 200 directly with the expected content type: %s\n' \
      "${#bad[@]}" "$((n_pages + n_twins))" "$(IFS=';'; printf '%s' "${bad[*]:0:5}")"
    return 1
  fi
  printf '%d pages (sitemap + %s) and %d Markdown twins all answer 200 directly as text/html and text/markdown\n' \
    "$n_pages" "$PAGES_INDEX_PATH" "$n_twins"
}

# sitemap_child_paths <file> — the paths of a sitemap index's child sitemaps.
sitemap_child_paths() {
  python3 - "$1" <<'PY'
import sys, xml.etree.ElementTree as ET
from urllib.parse import urlparse
root = ET.parse(sys.argv[1]).getroot()
if root.tag.rsplit('}', 1)[-1] == 'sitemapindex':
    for loc in root.iter():
        if loc.tag.rsplit('}', 1)[-1] == 'loc' and loc.text:
            print(urlparse(loc.text.strip()).path)
PY
}

check_not_found() {
  # Unique per run so a CDN/Pages cache can never serve a stale hit.
  local url="${BASE_URL}/this-route-must-not-exist-$$-${RANDOM}"
  probe_status "$url" 404
}

check_llms_txt() {
  local url="${BASE_URL}${LLMS_PATH}" bytes
  fetch_body "$url" || return 1
  bytes=$(wc -c <"$BODY_FILE")
  if (( bytes == 0 )); then
    printf 'GET %s returned HTTP 200 but a ZERO-BYTE body — llms.txt generation broke\n' "$url"
    rm -f "$BODY_FILE"
    return 1
  fi
  printf 'GET %s -> 200, %s bytes\n' "$url" "$bytes"
  rm -f "$BODY_FILE"
}

json_parses() {
  # Real JSON parse, not a substring sniff. python3 ships on GitHub's Ubuntu
  # runners and every machine this repo is developed on.
  python3 - "$1" <<'PY' || return 1
import sys, json
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        json.load(fh)
except Exception as exc:
    print(f"JSON parse error: {exc}", file=sys.stderr)
    sys.exit(1)
PY
}

# rfc9116_conformant <file> <expected-canonical-url-or-empty> — validate the
# fields RFC 9116 requires: Contact and Expires MUST be present, Expires MUST
# be a parseable timestamp IN THE FUTURE, Preferred-Languages must be
# present, and Canonical must be an absolute URL. When an expected canonical
# URL is supplied (canonical origins only — see below), Canonical must match
# it EXACTLY. That assertion is not pedantry: a Canonical pointing at a path
# that 404s makes the document non-conformant AND re-advertises a dead URL —
# the exact failure mode that put these checks here.
#
# The exact match is applied only when HOST is automancer.uk / www (the
# origin the file is generated to name). On any other host — the preview
# deploys this script also verifies — the served bytes legitimately still
# carry production's Canonical, so only structure is asserted there.
rfc9116_conformant() {
  python3 - "$1" "$2" <<'PY' || return 1
import sys, datetime

path, expected_canonicals = sys.argv[1], sys.argv[2].split()
fields = {}
canonicals = []
with open(path, encoding="utf-8") as fh:
    for line in fh:
        key, sep, value = line.partition(":")
        if sep and key.strip() == "Canonical":
            canonicals.append(value.strip())
        if sep and key.strip() and key.strip() not in fields:
            fields[key.strip()] = value.strip()

missing_contact = "Contact" not in fields
missing_expires = "Expires" not in fields
missing_languages = "Preferred-Languages" not in fields
missing_canonical = "Canonical" not in fields
missing = [
    name
    for name, absent in (
        ("Contact", missing_contact),
        ("Expires", missing_expires),
        ("Preferred-Languages", missing_languages),
        ("Canonical", missing_canonical),
    )
    if absent
]
if missing:
    print(f"missing required field(s): {', '.join(missing)}", file=sys.stderr)
    sys.exit(1)

expires_value = fields.get("Expires")
expires = None
if expires_value is not None:
    try:
        expires = datetime.datetime.fromisoformat(expires_value.replace("Z", "+00:00"))
    except ValueError:
        pass
if expires_value is not None and expires is None:
    print(f"Expires \"{expires_value}\" is not a parseable RFC 3339 timestamp", file=sys.stderr)
    sys.exit(1)
if expires is not None and expires <= datetime.datetime.now(datetime.timezone.utc):
    print(
        f"Expires \"{expires_value}\" is NOT in the future — the document is invalid (RFC 9116 §3.3)",
        file=sys.stderr,
    )
    sys.exit(1)

for canonical in canonicals:
    if not canonical.startswith(("http://", "https://")):
        print(f"Canonical \"{canonical}\" is not an absolute http(s) URL", file=sys.stderr)
        sys.exit(1)

# RFC 9116 §2.5.2: a file fetched from a URI that no Canonical field lists
# SHOULD NOT be trusted, so every URL the file is served at must be listed.
unlisted = [url for url in expected_canonicals if url not in canonicals]
if unlisted:
    print(
        f"Canonical lists {canonicals}, not the served URL(s) {unlisted} "
        "- a copy fetched from an unlisted URL is not to be trusted (RFC 9116 §2.5.2)",
        file=sys.stderr,
    )
    sys.exit(1)
PY
}

check_agent_manifest() {
  local url="${BASE_URL}${AGENT_MANIFEST_PATH}"
  fetch_body "$url" || return 1
  if ! json_parses "$BODY_FILE"; then
    printf 'GET %s returned HTTP 200 but the body is NOT valid JSON (first bytes: %s)\n' \
      "$url" "$(head -c 120 "$BODY_FILE" | tr -d '\n')"
    rm -f "$BODY_FILE"
    return 1
  fi
  printf 'GET %s -> 200 and parses as JSON\n' "$url"
  rm -f "$BODY_FILE"
}

# policy_shape_ok <file> — exit 0 only if <file> really is the stability
# policy we publish. "Is JSON" is not enough: the document is a promise, so the
# fields an agent relies on must be there, and it must cover itself.
policy_shape_ok() {
  python3 - "$1" "$STABILITY_POLICY_PATH" <<'PY'
import sys, json

try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        doc = json.load(fh)
except Exception as exc:
    print(f"JSON parse error: {exc}", file=sys.stderr)
    sys.exit(1)


def fail(message):
    print(message, file=sys.stderr)
    sys.exit(1)


if not isinstance(doc, dict):
    fail("payload is not a JSON object")
if not isinstance(doc.get("schemaVersion"), str) or not doc["schemaVersion"]:
    fail("schemaVersion missing")
if not isinstance(doc.get("effectiveFrom"), str) or not doc["effectiveFrom"]:
    fail("effectiveFrom missing — the policy does not say when it took effect")

stable = doc.get("stable")
if not isinstance(stable, list) or not stable:
    fail("stable[] missing or empty — this is not the policy document")
for rule in stable:
    if not isinstance(rule, dict) or not rule.get("what") or not rule.get("detail"):
        fail("a stable[] rule is missing what/detail")

paths = doc.get("endpointPaths")
if not isinstance(paths, list) or sys.argv[2] not in paths:
    fail(f"endpointPaths does not cover {sys.argv[2]} — the policy does not govern itself")

if not isinstance(doc.get("deprecations"), list):
    fail("deprecations[] missing — an agent cannot tell what is going away")

deprecation = doc.get("deprecation")
if not isinstance(deprecation, dict) or not isinstance(deprecation.get("minimumNoticeDays"), int):
    fail("deprecation.minimumNoticeDays missing — no notice period is promised")
PY
}

check_stability_policy() {
  local url="${BASE_URL}${STABILITY_POLICY_PATH}" verdict
  fetch_body "$url" || return 1
  if ! verdict=$(policy_shape_ok "$BODY_FILE" 2>&1); then
    printf 'GET %s returned HTTP 200 but is NOT the published stability policy: %s (first bytes: %s)\n' \
      "$url" "$(printf '%s' "$verdict" | tr -d '\n')" "$(head -c 120 "$BODY_FILE" | tr -d '\n')"
    rm -f "$BODY_FILE"
    return 1
  fi
  printf 'GET %s -> 200 and serves the published stability & deprecation policy\n' "$url"
  rm -f "$BODY_FILE"
}

# check_api_surface — every endpoint /api/index.json lists, plus /openapi.json,
# answers 200 with valid JSON. The checks above name a few surfaces; this one
# follows the site's own registry, so a new endpoint is covered the deploy it
# appears, and a Pages fault that breaks one cannot deploy green.
check_api_surface() {
  local index="${BASE_URL}/api/index.json" paths path n=0
  fetch_body "$index" || return 1
  if ! paths=$(python3 - "$BODY_FILE" 2>&1 <<'PY'
import json, sys
try:
    doc = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception as exc:
    sys.exit(f"not JSON: {exc}")
eps = doc.get("endpoints") if isinstance(doc, dict) else None
if not isinstance(eps, list) or not eps:
    sys.exit("endpoints[] missing or empty")
for e in eps:
    p = e.get("path") if isinstance(e, dict) else None
    if not isinstance(p, str) or not p.startswith("/"):
        sys.exit("an endpoint has no path")
    print(p)
PY
  ); then
    printf 'GET %s returned HTTP 200 but is not the API index: %s\n' "$index" "$(printf '%s' "$paths" | tr -d '\n')"
    rm -f "$BODY_FILE"
    return 1
  fi
  rm -f "$BODY_FILE"
  for path in $paths /openapi.json; do
    fetch_body "${BASE_URL}${path}" || return 1
    if ! json_parses "$BODY_FILE"; then
      printf 'GET %s%s returned HTTP 200 but the body is NOT valid JSON\n' "$BASE_URL" "$path"
      rm -f "$BODY_FILE"
      return 1
    fi
    rm -f "$BODY_FILE"
    n=$((n + 1))
  done
  printf 'GET /api/index.json -> its %d listed endpoints and /openapi.json all answer 200 with valid JSON\n' "$((n - 1))"
}

check_well_known() {
  local path
  for path in "${WELL_KNOWN_PATHS[@]}"; do
    fetch_body "${BASE_URL}${path}" || return 1
    rm -f "$BODY_FILE"
  done
  printf '%s -> 200\n' "${WELL_KNOWN_PATHS[*]}"
}

# security_headers_verdict <header-dump> — every SECURITY_HEADERS entry is
# present with exactly its value and no REPORTING_HEADERS entry is present;
# prints the ones that are wrong.
security_headers_verdict() {
  local dump=$1 entry name want got bad=()
  for entry in "${SECURITY_HEADERS[@]}"; do
    name=${entry%%: *} want=${entry#*: }
    got=$(tr -d '\r' <"$dump" | grep -i -m1 "^${name}:" | sed 's/^[^:]*:[[:space:]]*//' || true)
    [[ $got == "$want" ]] || bad+=("${name} is \"${got:-absent}\"")
  done
  if [[ $BASE_URL == "$EDGE_PROBE" ]]; then
    # The workers.dev zone adds its own reporting after the Worker answers.
    # Accept only its exact destination and policy, then check the public zone too.
    python3 -I - "$dump" <<'PY' || bad+=("unexpected probe reporting policy")
import json, sys
from email.parser import Parser
from urllib.parse import urlsplit
with open(sys.argv[1]) as f:
    f.readline()
    headers = Parser().parse(f)
if "Reporting-Endpoints" in headers:
    sys.exit(1)
if "NEL" in headers or "Report-To" in headers:
    if len(headers.get_all("NEL", [])) != 1 or len(headers.get_all("Report-To", [])) != 1:
        sys.exit(1)
    if json.loads(headers["NEL"]) != dict(report_to="cf-nel", success_fraction=0, max_age=604800):
        sys.exit(1)
    target = json.loads(headers["Report-To"])
    url = target["endpoints"][0]["url"]
    if target != dict(group="cf-nel", max_age=604800, endpoints=[dict(url=url)]):
        sys.exit(1)
    if urlsplit(url)._replace(query="").geturl() != "https://a.nel.cloudflare.com/report/v4":
        sys.exit(1)
PY
  else
    for name in "${REPORTING_HEADERS[@]}"; do
      if tr -d '\r' <"$dump" | grep -qi "^${name}:"; then bad+=("${name} is sent"); fi
    done
  fi
  (( ${#bad[@]} == 0 )) || { local IFS=';'; printf '%s' "${bad[*]}"; return 1; }
}

check_security_headers() {
  local dump err rc verdict probe url accept
  local probes=("${BASE_URL}/|text/html" "${BASE_URL}/|text/markdown" "${BASE_URL}/this-route-must-not-exist-$$-${RANDOM}|text/html")
  for probe in "${probes[@]}"; do
    url=${probe%|*} accept=${probe##*|}
    dump=$(need_tmp) err=$(need_tmp) rc=0
    curl -sS --max-time "$HTTP_TIMEOUT_SECS" -H "Accept: ${accept}" -o /dev/null -D "$dump" "$url" 2>"$err" || rc=$?
    if (( rc != 0 )); then
      printf 'GET %s did not complete: %s (%s)\n' "$url" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
      rm -f "$dump" "$err"
      return 1
    fi
    if ! verdict=$(security_headers_verdict "$dump"); then
      printf 'GET %s (Accept: %s) does not send the expected security headers: %s\n' "$url" "$accept" "$verdict"
      rm -f "$dump" "$err"
      return 1
    fi
    rm -f "$dump" "$err"
  done
  if [[ $BASE_URL == "$EDGE_PROBE" ]]; then
    printf 'probe security headers match the workers.dev policy. Public zone: '
    BASE_URL=https://automancer.uk check_security_headers
    return
  fi
  printf 'the page, its Markdown twin and a 404 all send the %d security headers and no reporting header\n' "${#SECURITY_HEADERS[@]}"
}

# check_edge_active_surfaces — active non-HTML markup (SVG, XML) carries a
# default-src 'none' + Trusted Types CSP header, and legacy stub paths
# (/services.html/index.html, //services.html/) redirect 301 at the edge rather
# than serving static HTML from the origin.
check_edge_active_surfaces() {
  local verdict
  if ! verdict=$(python3 - "$BASE_URL" "$HTTP_TIMEOUT_SECS" "$PREVIEW_MODE" 2>&1 <<'PY'
import http.client, ssl, sys
from urllib.parse import urlparse

u = urlparse(sys.argv[1])
timeout = float(sys.argv[2])

def req(path):
    conn = (
        http.client.HTTPSConnection(u.hostname, u.port or 443, timeout=timeout, context=ssl.create_default_context())
        if u.scheme == "https"
        else http.client.HTTPConnection(u.hostname, u.port or 80, timeout=timeout)
    )
    try:
        conn.request("GET", path, headers={"User-Agent": "automancer-verify/1"})
        res = conn.getresponse()
        res.read()
        hdrs = {k.lower(): v for k, v in res.getheaders()}
        return res.status, hdrs
    except Exception as exc:
        sys.exit(f"GET {sys.argv[1]}{path} did not complete: {exc}")
    finally:
        conn.close()

for path in ("/assets/images/logo.svg", "/field-notes/rss.xml"):
    code, hdrs = req(path)
    csp = hdrs.get("content-security-policy", "")
    if code != 200 or "default-src 'none'" not in csp or "require-trusted-types-for 'script'" not in csp:
        sys.exit(
            f'GET {sys.argv[1]}{path} answered HTTP {code} with Content-Security-Policy "{csp or "absent"}" '
            "— active XML/SVG must send default-src 'none' and Trusted Types"
        )

target = "/services/" if sys.argv[3] == "1" else "https://automancer.uk/services/"
for path in ("/services.html/index.html", "//services.html/"):
    code, hdrs = req(path)
    loc = hdrs.get("location", "")
    if code != 301 or loc != target:
        sys.exit(
            f"GET {sys.argv[1]}{path} answered HTTP {code} (Location: {loc or 'absent'}), "
            f"expected 301 to {target}"
        )

print("SVG/XML carry default-src 'none' + Trusted Types, and legacy stub paths 301 cleanly at the edge")
PY
  ); then
    printf '%s\n' "$(printf '%s' "$verdict" | tr '\n' ' ')"
    return 1
  fi
  printf '%s\n' "$verdict"
}

# check_page_csp — every served HTML page (/, /contact/, and a 404) carries the
# build's <meta http-equiv="content-security-policy"> starting from
# default-src 'none', enforcing Trusted Types, running no script from another
# origin (Turnstile runs only in the security check frame, which /contact/ alone
# may frame, t27305), scoping the intake API to /contact/, and letting the page
# send only to its own site: error
# reports go to the edge Worker's /_errors (t24432), so the Sentry DSN origin
# served in the page's JavaScript bundle must never be in connect-src.
check_page_csp() {
  local home_file contact_file notfound_file combined out err code verdict
  fetch_body "${BASE_URL}/" || return 1
  home_file=$BODY_FILE
  if ! fetch_body "${BASE_URL}/contact/"; then
    rm -f "$home_file"
    return 1
  fi
  contact_file=$BODY_FILE
  notfound_file=$(need_tmp) out=$(need_tmp) err=$(need_tmp)
  if ! curl -sS -L --max-redirs "$MAX_REDIRECTS" --max-time "$HTTP_TIMEOUT_SECS" \
    -o "$notfound_file" -w '%{http_code}' "${BASE_URL}/this-route-must-not-exist-csp-$$-${RANDOM}" >"$out" 2>"$err"; then
    printf 'GET 404 probe did not complete: %s\n' "$(tr -d '\n' <"$err")"
    rm -f "$home_file" "$contact_file" "$notfound_file" "$out" "$err"
    return 1
  fi
  code=$(cat "$out")
  rm -f "$out" "$err"
  if [[ $code != 404 ]]; then
    printf 'GET 404 CSP probe answered HTTP %s, expected 404\n' "$code"
    rm -f "$home_file" "$contact_file" "$notfound_file"
    return 1
  fi
  combined=$(need_tmp)
  if ! collect_homepage_bundles "$combined"; then
    rm -f "$home_file" "$contact_file" "$notfound_file" "$combined"
    return 1
  fi
  if ! verdict=$(python3 - "$PREVIEW_MODE" "$combined" "$home_file" "$contact_file" "$notfound_file" 2>&1 <<'PY'
import re, sys
from pathlib import Path
from urllib.parse import urlparse

preview = int(sys.argv[1]) == 1
bundle = Path(sys.argv[2]).read_text(encoding="utf-8", errors="replace")
origins = {
    f"{u.scheme}://{u.hostname}" + (f":{u.port}" if u.port else "")
    for m in re.findall(r"""["'`](https://[A-Za-z0-9]+@[^"'`/\s]+/\d+)["'`]""", bundle)
    for u in [urlparse(m)]
}
if len(origins) > 1:
    sys.exit(f"bundle carries more than one DSN origin: {', '.join(sorted(origins))}")
report_origin = next(iter(origins), None)
if not preview and not report_origin:
    sys.exit("served JS bundle carries no Sentry DSN origin to keep out of connect-src")

SECURITY_CHECK = "https://check.automancer.uk"
ENQUIRY = "https://api.automancer.uk"
BAD = re.compile(r"^\*|^https?://\*|^http:|unsafe-eval|^https?:$")

def parse_meta(html):
    m = re.search(r'<meta\s+http-equiv="content-security-policy"\s+content="([^"]*)"', html, re.I)
    if not m:
        return None
    pol = {}
    for part in m.group(1).split(";"):
        toks = part.strip().split()
        if toks:
            pol[toks[0].lower()] = toks[1:]
    return pol

for route, path in (("/", sys.argv[3]), ("/contact/", sys.argv[4]), ("/404", sys.argv[5])):
    pol = parse_meta(Path(path).read_text(encoding="utf-8", errors="replace"))
    if pol is None:
        sys.exit(f"{route} serves no <meta http-equiv=\"content-security-policy\">")
    is_contact = route == "/contact/"
    checks = [
        ("default-src", ["'none'"]),
        ("base-uri", ["'self'"]),
        ("form-action", ["'self'"]),
        ("img-src", ["'self'", "data:"]),
        ("font-src", ["'self'"]),
        ("script-src-attr", ["'none'"]),
        ("require-trusted-types-for", ["'script'"]),
        ("trusted-types", ["'none'"]),
    ]
    for name, want in checks:
        if pol.get(name) != want:
            sys.exit(f"{route} {name} is {pol.get(name)}, expected {want}")
    if report_origin and report_origin in pol.get("connect-src", []):
        sys.exit(f"{route} connect-src lets the browser post to Sentry ({report_origin}) itself; reports go to /_errors")
    want_connect = {"'self'"} | ({ENQUIRY} if is_contact else set())
    if set(pol.get("connect-src", [])) != want_connect:
        sys.exit(f"{route} connect-src is {sorted(pol.get('connect-src', []))}, expected {sorted(want_connect)}")
    if pol.get("frame-src") != ([SECURITY_CHECK] if is_contact else None):
        sys.exit(f"{route} frame-src is {pol.get('frame-src')}, expected {[SECURITY_CHECK] if is_contact else None}")
    external_scripts = [src for src in pol.get("script-src", []) if not src.startswith("'")]
    if external_scripts:
        sys.exit(f"{route} script-src lets scripts from {external_scripts} run in the page; only this site's own may")
    for name, srcs in pol.items():
        for src in srcs:
            if BAD.search(src):
                sys.exit(f"{route} {name} allows forbidden source {src}")

print("/, /contact/ and 404 enforce default-src 'none', Trusted Types and a connect-src of this site alone (/contact/ adds the enquiry API)")
PY
  ); then
    printf 'served page CSP check failed: %s\n' "$(printf '%s' "$verdict" | tr '\n' ' ')"
    rm -f "$home_file" "$contact_file" "$notfound_file" "$combined"
    return 1
  fi
  rm -f "$home_file" "$contact_file" "$notfound_file" "$combined"
  printf '%s\n' "$verdict"
}

# check_error_tunnel — the pages post error reports to the edge Worker at
# ERROR_TUNNEL_PATH, which passes them on to Sentry (t24432). Without it every
# report is lost and nothing says so. The Worker must refuse another site (403),
# another project (400), and more than one item in a request (400). The probes
# contain only empty diagnostics, which create no issues even if sent upstream.
readonly ERROR_TUNNEL_PATH='/_errors'
check_error_tunnel() {
  local probe origin project want batch out err body code type timestamp
  timestamp=$(date +%s)
  for probe in "https://evil.example|${EXPECTED_SENTRY_PROJECT_ID}|403|" "https://automancer.uk|1|400|" \
    "https://automancer.uk|${EXPECTED_SENTRY_PROJECT_ID}|400|?verify=batch"; do
    IFS='|' read -r origin project want batch <<<"$probe"
    body=$(need_tmp) out=$(need_tmp) err=$(need_tmp)
    printf '{"dsn":"https://verify@%s/%s"}\n' "${SENTRY_INGEST_URL#https://}" "$project" >"$body"
    printf '{"type":"client_report"}\n{"timestamp":%s,"discarded_events":[]}\n' "$timestamp" >>"$body"
    if [[ -n $batch ]]; then
      printf '{"type":"client_report"}\n{"timestamp":%s,"discarded_events":[]}\n' "$timestamp" >>"$body"
    fi
    if ! curl -sS --max-time "$HTTP_TIMEOUT_SECS" -X POST -H "Origin: ${origin}" -H 'Content-Type: text/plain;charset=UTF-8' \
      --data-binary "@${body}" -o /dev/null -w '%{http_code} %{content_type}' "${BASE_URL}${ERROR_TUNNEL_PATH}${batch}" >"$out" 2>"$err"; then
      printf 'POST %s did not complete: %s\n' "$ERROR_TUNNEL_PATH" "$(tr -d '\n' <"$err")"
      rm -f "$body" "$out" "$err"
      return 1
    fi
    read -r code type <"$out"
    rm -f "$body" "$out" "$err"
    if [[ $code != "$want" || $type != application/problem+json* ]]; then
      printf 'POST %s%s from %s for project %s answered HTTP %s (%s), expected %s problem+json\n' \
        "$ERROR_TUNNEL_PATH" "$batch" "$origin" "$project" "$code" "${type:-no type}" "$want"
      return 1
    fi
  done
  printf 'POST %s refuses another site (403), another project (400) and a batch (400)\n' "$ERROR_TUNNEL_PATH"
}

# check_release_hook — production only (t33984, t34473). deploy.yml and
# restore.yml post their GitHub Actions identity token to RELEASE_HOOK_PATH once
# a release is live, and the edge Worker then clears every page kept at every
# data centre. Two things can break in silence: the hook goes (a Worker without
# it, or a route that no longer reaches it), so releases leave old pages at the
# edge; or it opens, so anyone can make every data centre fetch every page from
# GitHub again. This posts with no token and with a forged one, and needs the
# Worker's 401 problem+json asking for a Bearer token for both. Neither probe
# reaches GitHub's keys: the forged token fails to parse before any fetch.
readonly RELEASE_HOOK_PATH='/_edge/release'
check_release_hook() {
  local probe auth query who hdr out err code type challenge
  for probe in "|" "Authorization: Bearer verify.forged.token|?verify=forged"; do
    IFS='|' read -r auth query <<<"$probe"
    who='no token'
    [[ -n $auth ]] && who='a forged token'
    hdr=$(need_tmp) out=$(need_tmp) err=$(need_tmp)
    if ! curl -sS --max-time "$HTTP_TIMEOUT_SECS" -X POST ${auth:+-H "$auth"} -D "$hdr" -o /dev/null \
      -w '%{http_code} %{content_type}' "${BASE_URL}${RELEASE_HOOK_PATH}${query}" >"$out" 2>"$err"; then
      printf 'POST %s did not complete: %s\n' "$RELEASE_HOOK_PATH" "$(tr -d '\n' <"$err")"
      rm -f "$hdr" "$out" "$err"
      return 1
    fi
    read -r code type <"$out"
    challenge=$(grep -i '^www-authenticate:' "$hdr" | head -1 | cut -d' ' -f2- | tr -d '\r')
    rm -f "$hdr" "$out" "$err"
    if [[ $code == 2* ]]; then
      printf 'POST %s%s with %s answered HTTP %s: the release hook clears the edge for anyone (docs/DEPLOYMENT.md, Releases clear the pages kept at the edge)\n' \
        "$RELEASE_HOOK_PATH" "$query" "$who" "$code"
      return 1
    fi
    if [[ $code != 401 || $type != application/problem+json* || $challenge != Bearer* ]]; then
      printf 'POST %s%s with %s answered HTTP %s (%s, WWW-Authenticate %s), expected the Worker'\''s 401 problem+json asking for a Bearer token: is the release hook still on the live Worker?\n' \
        "$RELEASE_HOOK_PATH" "$query" "$who" "$code" "${type:-no type}" "${challenge:-none}"
      return 1
    fi
  done
  printf 'POST %s refuses no token and a forged token (401, Bearer): only a release workflow clears the edge\n' "$RELEASE_HOOK_PATH"
}

# A Sentry envelope with one empty client report: it names this site's project
# and records nothing (no event, no issue), so posting it proves only whether
# the key in its DSN is one Sentry takes. Never prints the key.
sentry_probe_envelope() {
  printf '{"dsn":"https://%s@%s/%s"}\n{"type":"client_report"}\n{"timestamp":%s,"discarded_events":[]}\n' \
    "$2" "${SENTRY_INGEST_URL#https://}" "$EXPECTED_SENTRY_PROJECT_ID" "$(date +%s)" >"$1"
}

# check_error_tunnel_signs — production only (t24883). The Worker signs every
# report with its own key, the Worker secret SENTRY_KEY, because the key a page
# carries is refused by Sentry. So a lost or revoked SENTRY_KEY loses every
# report in silence; this posts an empty client report through the tunnel, as a
# page would, and needs Sentry's 200 for it.
check_error_tunnel_signs() {
  local body out err code type
  body=$(need_tmp) out=$(need_tmp) err=$(need_tmp)
  sentry_probe_envelope "$body" verify
  if ! curl -sS --max-time "$HTTP_TIMEOUT_SECS" -X POST -H "Origin: https://automancer.uk" -H 'Content-Type: text/plain;charset=UTF-8' \
    --data-binary "@${body}" -o /dev/null -w '%{http_code} %{content_type}' "${BASE_URL}${ERROR_TUNNEL_PATH}?verify=signed" >"$out" 2>"$err"; then
    printf 'POST %s did not complete: %s\n' "$ERROR_TUNNEL_PATH" "$(tr -d '\n' <"$err")"
    rm -f "$body" "$out" "$err"
    return 1
  fi
  read -r code type <"$out"
  rm -f "$body" "$out" "$err"
  case $code in
    200) printf 'POST %s with a report from this site -> 200 from Sentry: the Worker signs reports with a key Sentry takes\n' "$ERROR_TUNNEL_PATH" ;;
    503) printf 'POST %s answered 503: the Worker holds no SENTRY_KEY, so every error report is dropped (docs/DEPLOYMENT.md, error reports)\n' "$ERROR_TUNNEL_PATH"; return 1 ;;
    401 | 403) printf 'POST %s answered HTTP %s from Sentry: Sentry refuses the Worker'\''s SENTRY_KEY, so every error report is lost (revoked or wrong key; docs/DEPLOYMENT.md, error reports)\n' "$ERROR_TUNNEL_PATH" "$code"; return 1 ;;
    *) printf 'POST %s answered HTTP %s (%s), expected 200 from Sentry\n' "$ERROR_TUNNEL_PATH" "$code" "${type:-no type}"; return 1 ;;
  esac
}

# check_page_key_refused — production only (t24883). The DSN in the served
# bundle must not hold a key Sentry takes: anyone can read it, and until t24883
# anyone could post into the error monitor with it, from anywhere. Posts an empty
# client report straight to Sentry with the bundle's key and needs a refusal.
check_page_key_refused() {
  local combined key body out err code
  combined=$(need_tmp)
  if ! collect_homepage_bundles "$combined"; then rm -f "$combined"; return 1; fi
  key=$(python3 - "$combined" <<'PY'
import re, sys
from pathlib import Path
text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
keys = {m for m in re.findall(r"https://([A-Za-z0-9]+)(?::[A-Za-z0-9]*)?@[A-Za-z0-9.-]*ingest(?:\.de)?\.sentry\.io/\d+", text)}
sys.stdout.write(next(iter(keys)) if len(keys) == 1 else "")
PY
  )
  rm -f "$combined"
  if [[ -z $key ]]; then
    printf 'the served bundle carries no single Sentry DSN to test (see the error-monitoring check)\n'
    return 1
  fi
  body=$(need_tmp) out=$(need_tmp) err=$(need_tmp)
  sentry_probe_envelope "$body" "$key"
  key=''
  if ! curl -sS --max-time "$HTTP_TIMEOUT_SECS" -X POST -H 'Content-Type: application/x-sentry-envelope' \
    --data-binary "@${body}" -o /dev/null -w '%{http_code}' "${SENTRY_INGEST_URL}/api/${EXPECTED_SENTRY_PROJECT_ID}/envelope/" >"$out" 2>"$err"; then
    printf 'POST to Sentry did not complete: %s\n' "$(tr -d '\n' <"$err")"
    rm -f "$body" "$out" "$err"
    return 1
  fi
  code=$(cat "$out")
  rm -f "$body" "$out" "$err"
  case $code in
    401 | 403) printf 'Sentry refuses the key in the served bundle (HTTP %s): only the edge Worker can post into project %s\n' "$code" "$EXPECTED_SENTRY_PROJECT_ID" ;;
    2*) printf 'Sentry TAKES the key in the served bundle (HTTP %s): anyone can read it from the page and post into project %s directly. Set PUBLIC_AUT_SENTRY_WEB_DSN back to the key-less DSN and deactivate that key (docs/DEPLOYMENT.md, error reports)\n' "$code" "$EXPECTED_SENTRY_PROJECT_ID"; return 1 ;;
    *) printf 'Sentry answered HTTP %s to the bundle'\''s key, expected 401 or 403\n' "$code"; return 1 ;;
  esac
}

check_security_txt() {
  local url="${BASE_URL}${SECURITY_TXT_PATH}" verdict expected_canonical=''
  fetch_body "$url" || return 1
  # Canonical must list both served URLs only on the origin the file is generated to name;
  # preview origins get structural validation (see rfc9116_conformant).
  case "$HOST" in
    automancer.uk | www.automancer.uk) expected_canonical="${BASE_URL}/.well-known/security.txt ${BASE_URL}${SECURITY_TXT_PATH}" ;;
  esac
  if ! verdict=$(rfc9116_conformant "$BODY_FILE" "$expected_canonical" 2>&1); then
    printf 'GET %s returned HTTP 200 but VIOLATES RFC 9116: %s\n' "$url" "$(printf '%s' "$verdict" | tr -d '\n')"
    rm -f "$BODY_FILE"
    return 1
  fi
  printf 'GET %s -> 200 and satisfies RFC 9116 (Contact, future Expires, Canonical lists every served URL)\n' "$url"
  rm -f "$BODY_FILE"
}

# no_mail_verdict <domain> — reads the domain's MX, its TXT and _dmarc TXT from
# DOH_URL and prints what is missing for it to refuse forged mail, or a
# one-line summary when nothing is. An answer that cannot be read is a failure
# (never "no record"): a resolver error must not pass as a clean domain.
no_mail_verdict() {
  python3 - "$DOH_URL" "$1" "$HTTP_TIMEOUT_SECS" <<'PY'
import json, re, sys, urllib.request
doh, domain, timeout = sys.argv[1], sys.argv[2], float(sys.argv[3])
TYPES = {"MX": 15, "TXT": 16}
def answers(name, rtype):
    url = f"{doh}?name={name}&type={rtype}"
    req = urllib.request.Request(url, headers={"Accept": "application/dns-json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.load(r)
    except Exception as e:
        sys.exit(f"{rtype} {name}: DNS-over-HTTPS query to {doh} failed ({e})")
    if data.get("Status") not in (0, 3):  # NOERROR or NXDOMAIN; anything else is unreadable
        sys.exit(f"{rtype} {name}: resolver answered DNS status {data.get('Status')}")
    out = []
    for a in data.get("Answer") or []:
        if a.get("type") != TYPES[rtype]:
            continue  # a CNAME hop on the way
        v = str(a.get("data", ""))
        # TXT strings come quoted from some resolvers ("v=spf1" " -all"), bare from others.
        out.append("".join(re.findall(r'"((?:[^"\\]|\\.)*)"', v)) if v.startswith('"') else v)
    return out
bad = []
mx = [" ".join(m.split()) for m in answers(domain, "MX")]
if mx != ["0 ."]:
    bad.append(f"MX is {mx or 'absent'}, not the null MX \"0 .\" (mail to it would wait days to bounce)")
spf = [t for t in answers(domain, "TXT") if t.lower().startswith("v=spf1")]
if [" ".join(t.lower().split()) for t in spf] != ["v=spf1 -all"]:
    bad.append(f"SPF is {spf or 'absent'}, not exactly one \"v=spf1 -all\"")
dmarc = [t for t in answers(f"_dmarc.{domain}", "TXT") if t.lower().replace(" ", "").startswith("v=dmarc1")]
tags = {}
if len(dmarc) == 1:
    tags = {k.strip().lower(): v.strip().lower() for k, _, v in (p.partition("=") for p in dmarc[0].split(";")) if v}
if len(dmarc) != 1 or tags.get("p") != "reject" or tags.get("sp", "reject") != "reject" or tags.get("pct", "100") != "100":
    bad.append(f"DMARC is {dmarc or 'absent'}, not one record with p=reject (and no weaker sp= or pct=)")
if bad:
    print(f"{domain}: " + "; ".join(bad))
    sys.exit(1)
print(f"{domain}: null MX, SPF -all, DMARC p=reject")
PY
}

check_no_mail_domains() {
  local domain verdict ok=()
  for domain in "${NO_MAIL_DOMAINS[@]}"; do
    if ! verdict=$(no_mail_verdict "$domain" 2>&1); then
      printf '%s does not refuse forged mail: %s\n' "$domain" "$(printf '%s' "$verdict" | tr '\n' ' ')"
      return 1
    fi
    ok+=("$verdict")
  done
  local IFS=';'
  printf 'forged mail is refused: %s\n' "${ok[*]}"
}

# caa_verdict <domain> — reads the domain's CAA from DOH_URL and prints why it
# does not hold certificate issuance to CAA_ALLOWED, or a one-line summary.
# Fails when the answer is unreadable or unsigned (never "no record"), when no
# "issue" property is published (any CA may issue), when an issue or issuewild
# names a CA outside CAA_ALLOWED, when a CA in CAA_REQUIRED is missing (its
# renewals would be refused), or on a critical property CAs do not understand
# (every CA must then refuse, so no certificate renews).
caa_verdict() {
  python3 - "$DOH_URL" "$1" "$HTTP_TIMEOUT_SECS" "${CAA_REQUIRED[*]}" "${CAA_ALLOWED[*]}" <<'PY'
import json, re, sys, urllib.request
doh, domain, timeout = sys.argv[1], sys.argv[2], float(sys.argv[3])
required, allowed = sys.argv[4].split(), set(sys.argv[5].split())
req = urllib.request.Request(f"{doh}?name={domain}&type=CAA", headers={"Accept": "application/dns-json"})
try:
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.load(r)
except Exception as e:
    sys.exit(f"CAA {domain}: DNS-over-HTTPS query to {doh} failed ({e})")
if data.get("Status") != 0:
    sys.exit(f"CAA {domain}: resolver answered DNS status {data.get('Status')}")
def parse(v):
    # Presentation form `0 issue "letsencrypt.org"`, or RFC 3597 `\# len hex` from resolvers that do not decode CAA.
    m = re.fullmatch(r'(\d+)\s+([A-Za-z0-9]+)\s+"(.*)"', v.strip())
    if m:
        return int(m[1]), m[2].lower(), m[3]
    m = re.fullmatch(r'\\#\s+\d+\s+([0-9A-Fa-f\s]+)', v.strip())
    if m:
        b = bytes.fromhex("".join(m[1].split()))
        return b[0], b[2:2 + b[1]].decode().lower(), b[2 + b[1]:].decode()
    sys.exit(f"CAA {domain}: cannot read record {v!r}")
records = [parse(str(a.get("data", ""))) for a in data.get("Answer") or [] if a.get("type") == 257]
bad = []
if not data.get("AD"):
    bad.append("the answer is not DNSSEC-authenticated (AD), so a CA could be fed a forged one")
issue = {t: [v.split(";", 1)[0].strip().lower() for f, tag, v in records if tag == t] for t in ("issue", "issuewild")}
if not issue["issue"]:
    bad.append(f"no CAA issue property ({len(records)} record(s)): every public CA may issue for it")
outside = sorted({ca or ';' for t in issue for ca in issue[t] if ca not in allowed})
if outside:
    bad.append(f"issue/issuewild names {', '.join(outside)}, outside {' '.join(sorted(allowed))}")
missing = [ca for ca in required if issue["issue"] and ca not in issue["issue"]]
if missing:
    bad.append(f"issue lacks {', '.join(missing)}, which issues this zone's certificates now")
critical = sorted({tag for f, tag, v in records if f & 128 and tag not in ("issue", "issuewild", "iodef")})
if critical:
    bad.append(f"critical property {', '.join(critical)} makes every CA refuse")
if bad:
    print(f"{domain}: " + "; ".join(bad))
    sys.exit(1)
print(f"{domain}: CAA signed, issue {' '.join(sorted(set(issue['issue'])))}")
PY
}

check_caa() {
  local domain verdict ok=()
  for domain in "${CAA_DOMAINS[@]}"; do
    if ! verdict=$(caa_verdict "$domain" 2>&1); then
      printf '%s does not limit who may issue its certificates: %s\n' "$domain" "$(printf '%s' "$verdict" | tr '\n' ' ')"
      return 1
    fi
    ok+=("$verdict")
  done
  local IFS=';'
  printf 'only the CAs in use may issue: %s\n' "${ok[*]}"
}

# github_dns_verdict <name> — reads the name's A, AAAA and CNAME answers from
# DOH_URL and prints any that lead to GitHub Pages (185.199.108.0/22,
# 192.30.252.0/22, 2606:50c0::/32 or a *.github.io name), or a one-line summary
# when none does. An unreadable answer is a failure, never "no record".
github_dns_verdict() {
  python3 - "$DOH_URL" "$1" "$HTTP_TIMEOUT_SECS" <<'PY'
import ipaddress, json, sys, urllib.request
doh, name, timeout = sys.argv[1], sys.argv[2], float(sys.argv[3])
GITHUB = [ipaddress.ip_network(n) for n in ("185.199.108.0/22", "192.30.252.0/22", "2606:50c0::/32")]
seen, bad = [], []
for rtype in ("A", "AAAA", "CNAME"):
    req = urllib.request.Request(f"{doh}?name={name}&type={rtype}", headers={"Accept": "application/dns-json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.load(r)
    except Exception as e:
        sys.exit(f"{rtype} {name}: DNS-over-HTTPS query to {doh} failed ({e})")
    if data.get("Status") not in (0, 3):
        sys.exit(f"{rtype} {name}: resolver answered DNS status {data.get('Status')}")
    for a in data.get("Answer") or []:
        v = str(a.get("data", "")).rstrip(".").lower()
        seen.append(v)
        if v == "github.io" or v.endswith(".github.io"):
            bad.append(v)
            continue
        try:
            ip = ipaddress.ip_address(v)
        except ValueError:
            continue
        if any(ip in n for n in GITHUB):
            bad.append(v)
if bad:
    print(f"{name} leads to GitHub Pages ({', '.join(sorted(set(bad)))}): another Pages site could claim it")
    sys.exit(1)
if not seen:
    print(f"{name} has no A, AAAA or CNAME answer")
    sys.exit(1)
print(f"{name}: {len(set(seen))} answer(s), none at GitHub")
PY
}

check_no_github_dns() {
  local name verdict ok=()
  for name in "${SITE_NAMES[@]}"; do
    if ! verdict=$(github_dns_verdict "$name" 2>&1); then
      printf '%s\n' "$(printf '%s' "$verdict" | tr '\n' ' ')"
      return 1
    fi
    ok+=("$verdict")
  done
  local IFS=';'
  printf 'no site name points at GitHub Pages: %s\n' "${ok[*]}"
}

# check_www_redirect — www answers exactly one 301 to the same path and query
# on the apex, carrying the edge HSTS header (so it came from the Worker, not
# from GitHub or a bare Cloudflare redirect).
check_www_redirect() {
  local url="${WWW_URL}${WWW_PROBE}" want="https://automancer.uk${WWW_PROBE}" hdr err rc=0 code location hsts
  hdr=$(need_tmp) err=$(need_tmp)
  curl -sS --max-time "$HTTP_TIMEOUT_SECS" -o /dev/null -D "$hdr" "$url" 2>"$err" || rc=$?
  if (( rc != 0 )); then
    printf 'GET %s did not complete: %s (%s)\n' "$url" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
    rm -f "$hdr" "$err"
    return 1
  fi
  code=$(head -1 "$hdr" | awk '{print $2}')
  location=$(grep -i '^location:' "$hdr" | head -1 | cut -d' ' -f2- | tr -d '\r')
  hsts=$(grep -i '^strict-transport-security:' "$hdr" | head -1 | cut -d' ' -f2- | tr -d '\r')
  rm -f "$hdr" "$err"
  if [[ $code != 301 || $location != "$want" ]]; then
    printf 'GET %s answered HTTP %s to %s, not one 301 to %s\n' "$url" "$code" "${location:-nowhere}" "$want"
    return 1
  fi
  if [[ $hsts != 'max-age=15552000' ]]; then
    printf 'GET %s redirected without the edge HSTS header (got %s): it did not come from the Worker\n' "$url" "${hsts:-none}"
    return 1
  fi
  printf 'GET %s -> 301 %s with the edge headers\n' "$url" "$location"
}

# check_security_check_frame — the security check frame /contact/ loads (t27305)
# answers from the Worker on its own host: framed only by automancer.uk, running
# only its own hashed script and Turnstile's entry point, with no way to connect
# anywhere, and nothing else served on that host.
check_security_check_frame() {
  local page hdr missing err rc=0 code verdict
  page=$(need_tmp) hdr=$(need_tmp) missing=$(need_tmp) err=$(need_tmp)
  curl -sS --max-time "$HTTP_TIMEOUT_SECS" -o "$page" -D "$hdr" "${CHECK_URL}/" 2>"$err" || rc=$?
  if (( rc != 0 )); then
    printf 'GET %s/ did not complete: %s (%s)\n' "$CHECK_URL" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
    rm -f "$page" "$hdr" "$missing" "$err"
    return 1
  fi
  code=$(curl -sS --max-time "$HTTP_TIMEOUT_SECS" -o /dev/null -D "$missing" -w '%{http_code}' "${CHECK_URL}/contact/" 2>"$err") || code=000
  if ! verdict=$(python3 - "$page" "$hdr" "$missing" "$code" "$CHECK_PERMISSIONS" 2>&1 <<'PY'
import base64, hashlib, re, sys
from pathlib import Path

body = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
def headers(path):
    out = {}
    for line in Path(path).read_text(encoding="utf-8", errors="replace").splitlines()[1:]:
        name, _, value = line.partition(":")
        if value:
            out[name.strip().lower()] = value.strip()
    return out
first = Path(sys.argv[2]).read_text(encoding="utf-8", errors="replace").splitlines()[:1]
status = first[0].split()[1] if first and len(first[0].split()) > 1 else "?"
got = headers(sys.argv[2])
if status != "200":
    sys.exit(f"the frame answered HTTP {status}, expected 200")
if not got.get("content-type", "").startswith("text/html"):
    sys.exit(f"the frame is {got.get('content-type')}, expected text/html")
pol = {}
for part in got.get("content-security-policy", "").split(";"):
    toks = part.strip().split()
    if toks:
        pol[toks[0].lower()] = toks[1:]
want = {
    "default-src": ["'none'"],
    "frame-ancestors": ["https://automancer.uk"],
    "frame-src": ["https://challenges.cloudflare.com"],
    "base-uri": ["'none'"],
    "form-action": ["'none'"],
    "require-trusted-types-for": ["'script'"],
    "trusted-types": ["'none'"],
}
for name, value in want.items():
    if pol.get(name) != value:
        sys.exit(f"the frame's {name} is {pol.get(name)}, expected {value}")
if "connect-src" in pol:
    sys.exit(f"the frame may connect to {pol['connect-src']}; it must connect nowhere")
scripts = pol.get("script-src", [])
external = [s for s in scripts if not s.startswith("'")]
if external != ["https://challenges.cloudflare.com/turnstile/v0/api.js"]:
    sys.exit(f"the frame may run scripts from {external}, expected only Turnstile's entry point")
if any(not re.fullmatch(r"'sha256-[A-Za-z0-9+/=]+'", s) for s in scripts if s.startswith("'")):
    sys.exit(f"the frame's script-src allows {scripts}: only hashes and Turnstile's entry point")
for inline in re.findall(r"<script>(.*?)</script>", body, re.S):
    digest = "'sha256-" + base64.b64encode(hashlib.sha256(inline.encode()).digest()).decode() + "'"
    if digest not in scripts:
        sys.exit("the frame's own script is not the one its policy allows, so the check cannot start")
if 'data-parent="https://automancer.uk"' not in body:
    sys.exit("the frame sends its token to a parent other than https://automancer.uk")
if got.get("permissions-policy") != sys.argv[5]:
    sys.exit(f"the frame's Permissions-Policy is {got.get('permissions-policy')!r}, expected CHECK_PERMISSIONS")
if sys.argv[4] != "404" or "frame-ancestors 'none'" not in headers(sys.argv[3]).get("content-security-policy", ""):
    sys.exit(f"another path on the check host answered HTTP {sys.argv[4]}, expected an unframeable 404")
print("the check frame runs only its own script and Turnstile, framed by automancer.uk alone, passes Turnstile only its own browser features, and serves nothing else")
PY
  ); then
    printf 'security check frame: %s\n' "$(printf '%s' "$verdict" | tr '\n' ' ')"
    rm -f "$page" "$hdr" "$missing" "$err"
    return 1
  fi
  rm -f "$page" "$hdr" "$missing" "$err"
  printf '%s\n' "$verdict"
}

# check_mail_tls — mail servers sending to MAIL_DOMAIN can find and parse its
# MTA-STS policy, the policy covers every MX the domain publishes, its DNS id
# names the served text, and TLS reports have an address (t29449).
check_mail_tls() {
  local body hdr err rc=0 verdict
  body=$(need_tmp) hdr=$(need_tmp) err=$(need_tmp)
  # No -L: a sender never follows a redirect for the policy (RFC 8461 section 3.3).
  curl -sS --max-time "$HTTP_TIMEOUT_SECS" -o "$body" -D "$hdr" "${MTA_STS_URL}/.well-known/mta-sts.txt" 2>"$err" || rc=$?
  if (( rc != 0 )); then
    printf 'GET %s/.well-known/mta-sts.txt did not complete: %s (%s)\n' "$MTA_STS_URL" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
    rm -f "$body" "$hdr" "$err"
    return 1
  fi
  if ! verdict=$(python3 - "$body" "$hdr" "$DOH_URL" "$MAIL_DOMAIN" "$HTTP_TIMEOUT_SECS" 2>&1 <<'PY'
import hashlib, json, re, sys, urllib.request
from pathlib import Path

body_path, hdr_path, doh, domain, timeout = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], float(sys.argv[5])
raw = Path(body_path).read_bytes()
lines = Path(hdr_path).read_text(encoding="utf-8", errors="replace").splitlines()
status = lines[0].split()[1] if lines and len(lines[0].split()) > 1 else "?"
got = {}
for line in lines[1:]:
    name, _, value = line.partition(":")
    if value:
        got[name.strip().lower()] = value.strip()
if status != "200":
    sys.exit(f"the policy answered HTTP {status}, expected 200 (senders follow no redirect)")
if got.get("content-type", "").split(";")[0].strip().lower() != "text/plain":
    sys.exit(f"the policy is {got.get('content-type')}, expected text/plain")
text = raw.decode("ascii", errors="replace")
fields = {}
for line in [l for l in re.split(r"\r?\n", text) if l]:
    m = re.fullmatch(r"([A-Za-z0-9_]+):[ \t]*(\S+)", line)
    if not m:
        sys.exit(f"the policy has a line senders cannot parse: {line!r}")
    fields.setdefault(m.group(1), []).append(m.group(2))
if not text.startswith("version: STSv1"):
    sys.exit("the policy does not start with version: STSv1")
mode = (fields.get("mode") or ["absent"])[0]
if mode not in ("testing", "enforce"):
    sys.exit(f"the policy's mode is {mode}, expected testing or enforce")
age = (fields.get("max_age") or [""])[0]
if not age.isdigit() or not 86400 <= int(age) <= 31557600:
    sys.exit(f"the policy's max_age is {age or 'absent'}, expected 86400 to 31557600 seconds")
patterns = fields.get("mx", [])

def answers(name, rtype):
    code = {"MX": 15, "TXT": 16}[rtype]
    req = urllib.request.Request(f"{doh}?name={name}&type={rtype}", headers={"Accept": "application/dns-json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.load(r)
    except Exception as e:
        sys.exit(f"{rtype} {name}: DNS-over-HTTPS query to {doh} failed ({e})")
    if data.get("Status") not in (0, 3):  # NOERROR or NXDOMAIN; anything else is unreadable
        sys.exit(f"{rtype} {name}: resolver answered DNS status {data.get('Status')}")
    out = []
    for a in data.get("Answer") or []:
        if a.get("type") != code:
            continue  # a CNAME hop on the way
        v = str(a.get("data", ""))
        # TXT strings come quoted from some resolvers, bare from others.
        out.append("".join(re.findall(r'"((?:[^"\\]|\\.)*)"', v)) if v.startswith('"') else v)
    return out

def covers(pattern, host):
    # RFC 8461 section 4.1: "*." stands for exactly one leftmost label.
    if pattern.startswith("*."):
        head, _, rest = host.partition(".")
        return bool(head) and rest == pattern[2:]
    return host == pattern

hosts = [m.split()[-1].rstrip(".").lower() for m in answers(domain, "MX")]
if not hosts:
    sys.exit(f"{domain} publishes no MX")
uncovered = [h for h in hosts if not any(covers(p.lower(), h) for p in patterns)]
if uncovered:
    sys.exit(f"MX {', '.join(uncovered)} matches no mx line of the policy ({', '.join(patterns) or 'none'}): mail to it would be refused under enforce")
sts = [t for t in answers(f"_mta-sts.{domain}", "TXT") if t.startswith("v=STSv1")]
if len(sts) != 1:
    sys.exit(f"_mta-sts.{domain} has {len(sts)} v=STSv1 records, expected exactly one")
tags = dict(p.strip().partition("=")[::2] for p in sts[0].split(";") if p.strip())
want = hashlib.sha256(raw).hexdigest()[:32]
if tags.get("id") != want:
    sys.exit(f"_mta-sts.{domain} id is {tags.get('id')}, but the served policy's id is {want} (mtaStsId): publish the new id after the policy")
rpt = [t for t in answers(f"_smtp._tls.{domain}", "TXT") if t.startswith("v=TLSRPTv1")]
rua = dict(p.strip().partition("=")[::2] for p in rpt[0].split(";") if p.strip()).get("rua", "") if len(rpt) == 1 else ""
if len(rpt) != 1 or not re.match(r"(mailto:[^,@\s]+@[^,\s]+|https://\S+)", rua):
    sys.exit(f"_smtp._tls.{domain} has {rpt or 'no TLS-RPT record'}, expected one v=TLSRPTv1 with a mailto: or https: rua")
print(f"{domain} mail must use TLS: MTA-STS mode {mode}, max_age {age}, id {want}, covers {len(hosts)} MX; TLS reports to {rua}")
PY
  ); then
    printf 'mail TLS policy: %s\n' "$(printf '%s' "$verdict" | tr '\n' ' ')"
    rm -f "$body" "$hdr" "$err"
    return 1
  fi
  rm -f "$body" "$hdr" "$err"
  printf '%s\n' "$verdict"
}

# redirect_hop <url> — one request, no redirect followed. Prints
# "<status>|<location>|<hsts>", or a reason and returns 1.
redirect_hop() {
  local url=$1 hdr err rc=0 code location hsts
  hdr=$(need_tmp) err=$(need_tmp)
  curl -sS --max-time "$HTTP_TIMEOUT_SECS" -o /dev/null -D "$hdr" "$url" 2>"$err" || rc=$?
  if (( rc != 0 )); then
    printf 'GET %s did not complete: %s (%s)\n' "$url" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
    rm -f "$hdr" "$err"
    return 1
  fi
  code=$(head -1 "$hdr" | awk '{print $2}')
  location=$(grep -i '^location:' "$hdr" | head -1 | cut -d' ' -f2- | tr -d '\r')
  hsts=$(grep -i '^strict-transport-security:' "$hdr" | head -1 | cut -d' ' -f2- | tr -d '\r')
  rm -f "$hdr" "$err"
  printf '%s|%s|%s\n' "$code" "$location" "$hsts"
}

# hsts_strong <value> — max-age of at least REDIRECT_HSTS_MIN_AGE and includeSubDomains.
hsts_strong() {
  local value=${1,,} age
  [[ $value =~ (^|;)[[:space:]]*max-age=\"?([0-9]+) ]] || return 1
  age=${BASH_REMATCH[2]}
  (( 10#$age >= REDIRECT_HSTS_MIN_AGE )) || return 1
  [[ $value =~ (^|;)[[:space:]]*includesubdomains[[:space:]]*(;|$) ]]
}

# check_redirect_domains — every REDIRECT_DOMAINS name upgrades plain HTTP on
# its own name first, then answers HTTPS with one 301 to the same path and
# query on automancer.uk, carrying an HSTS policy a browser will keep.
check_redirect_domains() {
  local name http_url https_url hop code location hsts want ok=()
  for name in "${REDIRECT_DOMAINS[@]}"; do
    http_url="${REDIRECT_HTTP_BASE}${name}${REDIRECT_PROBE}"
    https_url="${REDIRECT_HTTPS_BASE}${name}${REDIRECT_PROBE}"
    hop=$(redirect_hop "$http_url") || { printf '%s\n' "$hop"; return 1; }
    IFS='|' read -r code location hsts <<<"$hop"
    want="https://${name}${REDIRECT_PROBE}"
    if [[ $code != 301 || $location != "$want" ]]; then
      printf 'GET %s answered HTTP %s to %s, not one 301 to %s: plain HTTP must upgrade on the same name first, or the browser never keeps its HSTS\n' \
        "$http_url" "$code" "${location:-nowhere}" "$want"
      return 1
    fi
    hop=$(redirect_hop "$https_url") || { printf '%s\n' "$hop"; return 1; }
    IFS='|' read -r code location hsts <<<"$hop"
    want="https://automancer.uk${REDIRECT_PROBE}"
    if [[ $code != 301 || $location != "$want" ]]; then
      printf 'GET %s answered HTTP %s to %s, not one 301 to %s (same path and query)\n' \
        "$https_url" "$code" "${location:-nowhere}" "$want"
      return 1
    fi
    if ! hsts_strong "$hsts"; then
      printf 'GET %s sent HSTS "%s", not max-age>=%s with includeSubDomains\n' \
        "$https_url" "${hsts:-none}" "$REDIRECT_HSTS_MIN_AGE"
      return 1
    fi
    ok+=("$name")
  done
  local IFS=' '
  printf '%s: HTTP upgrades on the same name, HTTPS 301s to automancer.uk with path, query and HSTS kept\n' "${ok[*]}"
}

xml_parses() {
  # Real XML parse, not a substring sniff. python3 ships on GitHub's Ubuntu
  # runners and every machine this repo is developed on.
  python3 - "$1" <<'PY' || return 1
import sys, xml.etree.ElementTree as ET
try:
    ET.parse(sys.argv[1])
except Exception as exc:
    print(f"XML parse error: {exc}", file=sys.stderr)
    sys.exit(1)
PY
}

check_sitemap() {
  local url="${BASE_URL}${SITEMAP_PATH}"
  fetch_body "$url" || return 1
  if ! xml_parses "$BODY_FILE"; then
    printf 'GET %s returned HTTP 200 but the body is NOT well-formed XML (first bytes: %s)\n' \
      "$url" "$(head -c 120 "$BODY_FILE" | tr -d '\n')"
    rm -f "$BODY_FILE"
    return 1
  fi
  # The index only points at the real sitemaps; a broken child is the failure
  # that matters. Each <loc>'s path is fetched from BASE_URL, so a preview or
  # the self-test never reaches production.
  local children child n=0
  children=$(sitemap_child_paths "$BODY_FILE")
  rm -f "$BODY_FILE"
  for child in $children; do
    fetch_body "${BASE_URL}${child}" || return 1
    if ! xml_parses "$BODY_FILE"; then
      printf 'GET %s%s (listed by %s) returned HTTP 200 but is NOT well-formed XML\n' "$BASE_URL" "$child" "$SITEMAP_PATH"
      rm -f "$BODY_FILE"
      return 1
    fi
    rm -f "$BODY_FILE"
    n=$((n + 1))
  done
  printf 'GET %s -> 200 and parses as XML, with %d child sitemap(s) that parse too\n' "$url" "$n"
}

check_homepage_anchor() {
  local url="${BASE_URL}/"
  fetch_body "$url" || return 1
  if ! grep -qF -- "$HOMEPAGE_ANCHOR" "$BODY_FILE"; then
    printf 'homepage %s does NOT contain the expected structural string \"%s\" — the served page is not the current Automancer homepage (stale deploy, wrong site, or the footer/legal block changed)\n' \
      "$url" "$HOMEPAGE_ANCHOR"
    rm -f "$BODY_FILE"
    return 1
  fi
  if grep -qF -- "$OFFSITE_LOCK_MARK" "$BODY_FILE"; then
    printf 'homepage %s still carries the GitHub Pages lock (%s): the edge Worker did not take it out, so visitors see a blank page with one line of text\n' \
      "$url" "$OFFSITE_LOCK_MARK"
    rm -f "$BODY_FILE"
    return 1
  fi
  printf 'GET %s -> 200, contains \"%s\" and no GitHub Pages lock\n' "$url" "$HOMEPAGE_ANCHOR"
  rm -f "$BODY_FILE"
}

check_revision() {
  local url="${BASE_URL}/" match served
  fetch_body "$url" || return 1
  if ! match=$(/usr/bin/grep -oE 'build:</span><b>[0-9a-f]{7}</b>' "$BODY_FILE"); then
    printf 'homepage %s does NOT expose a seven-character build revision in the proof strip — cannot prove which deploy is serving\n' "$url"
    rm -f "$BODY_FILE"
    return 1
  fi
  rm -f "$BODY_FILE"
  match=${match%%$'\n'*}
  served=${match#*<b>}
  served=${served%</b>}
  if [[ $served != "$EXPECTED_REVISION" ]]; then
    printf 'homepage %s serves build revision %s, expected deployed revision %s — the previous deploy may still be live\n' \
      "$url" "$served" "$EXPECTED_REVISION"
    return 1
  fi
  printf 'GET %s -> 200 and serves expected build revision %s\n' "$url" "$served"
}

# check_edge_source — production runs the edge Worker this revision ships (t25749).
# The Worker is deployed by hand (ops/edge/deploy.sh), apart from the Pages merge, and it is
# where the site's privacy and security live: it keeps visitors' IP addresses from GitHub and
# Sentry, holds the Sentry key and sets every security header. Most of that cannot be seen
# from outside, so a merged fix nobody deployed, or a Worker left running from an unmerged
# branch or a working copy, would pass every other check. deploy.sh binds the SHA-256 of the
# bytes it uploads and the Worker names it on every response; this compares it with the file.
edge_source_of() {
  python3 -I -c 'import hashlib, sys; print("sha256:" + hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$1"
}

check_edge_source() {
  local url="${BASE_URL}/" dump err rc=0 served want
  if [[ ! -r $EDGE_WORKER_FILE ]]; then
    printf 'cannot read %s, the edge Worker this revision ships\n' "$EDGE_WORKER_FILE"
    return 1
  fi
  want=$(edge_source_of "$EDGE_WORKER_FILE")
  dump=$(need_tmp) err=$(need_tmp)
  curl -sS --max-time "$HTTP_TIMEOUT_SECS" -o /dev/null -D "$dump" "$url" 2>"$err" || rc=$?
  if (( rc != 0 )); then
    printf 'GET %s did not complete: %s (%s)\n' "$url" "$(tr -d '\n' <"$err")" "$(curl_exit_hint "$rc")"
    rm -f "$dump" "$err"
    return 1
  fi
  served=$(tr -d '\r' <"$dump" | grep -i -m1 "^${EDGE_SOURCE_HEADER}:" | sed 's/^[^:]*:[[:space:]]*//' || true)
  rm -f "$dump" "$err"
  if [[ -z $served ]]; then
    printf 'GET %s names no %s: the live edge Worker was not deployed with ops/edge/deploy.sh, so nothing shows it runs reviewed code (docs/DEPLOYMENT.md, which Worker is live)\n' "$url" "$EDGE_SOURCE_HEADER"
    return 1
  fi
  if [[ $served != "$want" ]]; then
    printf 'the live edge Worker runs %s, but ops/edge/worker.js at this revision is %s: deploy it with ops/edge/deploy.sh, or find which branch or working copy is live (docs/DEPLOYMENT.md, which Worker is live)\n' "$served" "$want"
    return 1
  fi
  printf 'GET %s -> the live edge Worker runs ops/edge/worker.js at this revision (%s)\n' "$url" "$served"
}

# Error monitoring is a SETUP condition, and setup conditions must be loud.
#
# src/scripts/sentry.ts initialises only when `PROD && dsn`. The DSN comes from
# a CI repository variable. If that variable is ever unset, renamed, or lost in
# a workflow edit, the site builds green, deploys green, and error monitoring is
# simply OFF — with nothing anywhere reporting it. A missing DSN is a condition
# of OUR SETUP, not of the world, and it is the only kind a human can fix.
#
# Presence of *any* Sentry ingest URL is not enough: a DSN for a different
# project (rotated key, sibling project in the same org, a project nobody
# watches) looks identical to the old grep. The check compares the project
# id in the served bundle against EXPECTED_SENTRY_PROJECT_ID, which is the
# committed intent — not a copy of the CI variable that supplied the DSN.
#
# Checked here rather than in the test suite because the suite builds WITHOUT a
# DSN (correctly — dev, preview and test must not consume the production error
# budget), so only production can answer this.
#
# extract_sentry_project_ids and sentry_bundle_verdict never print a DSN.

extract_sentry_project_ids() {
  # Numeric path after the ingest host, optionally under /api/. The org id
  # lives in the hostname (oNNNN.ingest...) and is not a project id.
  python3 - "$1" <<'PY'
import re, sys
from pathlib import Path
text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
ids = re.findall(r"ingest(?:\.de)?\.sentry\.io(?:/api)?/(\d+)", text)
seen = []
for i in ids:
    if i not in seen:
        seen.append(i)
sys.stdout.write("\n".join(seen))
PY
}

# sentry_bundle_verdict <js-file> <label>
# Prints one diagnosis line. Returns 0 only when every extracted project id
# is EXPECTED_SENTRY_PROJECT_ID. Distinguishes "no DSN" (blames the CI
# variable) from "wrong project" (names expected vs found).
sentry_bundle_verdict() {
  local bundle_file=$1 label=$2
  local ids_raw id found_list
  local -a found=() unexpected=()
  if ! ids_raw=$(extract_sentry_project_ids "$bundle_file"); then
    printf 'could not parse %s for a Sentry project id\n' "$label"
    return 1
  fi
  if [[ -z $ids_raw ]]; then
    printf 'bundle %s contains NO Sentry ingest DSN — error monitoring is OFF in production. This is a missing-DSN failure, not a wrong-project mismatch: no ingest URL is present at all. src/scripts/sentry.ts only initialises when PROD && dsn, so a renamed or unset GitHub Actions variable named PUBLIC_AUT_SENTRY_WEB_DSN yields a green build and a silent dark monitor. Check that repository variable'\''s name; the application code is not what went missing.\n' "$label"
    return 1
  fi
  while IFS= read -r id; do
    [[ -n $id ]] || continue
    found+=("$id")
    if [[ $id != "$EXPECTED_SENTRY_PROJECT_ID" ]]; then
      unexpected+=("$id")
    fi
  done <<< "$ids_raw"
  found_list=$(IFS=,; printf '%s' "${found[*]}")
  if (( ${#unexpected[@]} > 0 )); then
    printf 'bundle %s carries a Sentry DSN for project %s, expected %s (%s) — errors would go to the WRONG project. A DSN is present, so this is not the missing-variable failure; PUBLIC_AUT_SENTRY_WEB_DSN is a DSN for a different project than %s.\n' \
      "$label" "$found_list" "$EXPECTED_SENTRY_PROJECT_ID" "$EXPECTED_SENTRY_PROJECT_SLUG" "$EXPECTED_SENTRY_PROJECT_SLUG"
    return 1
  fi
  printf 'bundle %s carries a Sentry DSN for expected project %s (%s) — error monitoring is live on the right project\n' \
    "$label" "$EXPECTED_SENTRY_PROJECT_ID" "$EXPECTED_SENTRY_PROJECT_SLUG"
}

check_sentry_live() {
  local rc=0 combined
  combined=$(need_tmp)
  if ! collect_homepage_bundles "$combined"; then rm -f "$combined"; return 1; fi
  sentry_bundle_verdict "$combined" "$SENTRY_LABEL" || rc=$?
  rm -f "$combined"
  return "$rc"
}

# preview mode: the assertion inverted.
#
# The preview target (docs/DEPLOYMENT.md) is built WITHOUT
# PUBLIC_AUT_SENTRY_WEB_DSN on purpose — a rehearsal must not consume the
# production error budget and must not look like production in Sentry. So on a
# preview the passing state is the one that fails in production: no ingest DSN
# at all. Running the same checker with --preview keeps one implementation of
# "what a preview must serve" instead of a second, weaker spot-check.
#
# sentry_inert_verdict <js-file> <label> — one diagnosis line, 0 only when the
# bundle carries no ingest DSN. Never prints a DSN.
sentry_inert_verdict() {
  local bundle_file=$1 label=$2
  local ids_raw found_list
  if ! ids_raw=$(extract_sentry_project_ids "$bundle_file"); then
    printf 'could not parse %s for a Sentry project id\n' "$label"
    return 1
  fi
  if [[ -n $ids_raw ]]; then
    found_list=$(printf '%s' "$ids_raw" | paste -sd, -)
    printf 'bundle %s carries a Sentry ingest DSN for project %s — this is the NON-PRODUCTION preview target and must not report into a real error budget. Build the preview without PUBLIC_AUT_SENTRY_WEB_DSN (docs/DEPLOYMENT.md, "The preview target").\n' \
      "$label" "$found_list"
    return 1
  fi
  printf 'bundle %s carries no Sentry ingest DSN — error monitoring is deliberately inert on this non-production target\n' "$label"
}

check_sentry_inert() {
  local rc=0 combined
  combined=$(need_tmp)
  if ! collect_homepage_bundles "$combined"; then rm -f "$combined"; return 1; fi
  sentry_inert_verdict "$combined" "$SENTRY_LABEL" || rc=$?
  rm -f "$combined"
  return "$rc"
}

# collect_homepage_bundles <outfile> — concatenate the same-origin JS the
# homepage loads, exactly as check_sentry_live and check_sentry_inert need it,
# and set SENTRY_LABEL to the script list for their diagnosis lines. Returns
# non-zero when the page or one of its bundles cannot be fetched.
SENTRY_LABEL=''
collect_homepage_bundles() {
  local outfile=$1 url="${BASE_URL}/" script inline
  local -a scripts=()
  SENTRY_LABEL=''
  fetch_body "$url" || return 1
  # Same-origin JS the homepage actually loads. Every page runs one page-load
  # module (BaseLayout.astro: the Sentry bootstrap, prefetch and main.ts).
  # When the DSN is present it lazily imports Sentry, so it is an /_astro/
  # file. When PUBLIC_AUT_SENTRY_WEB_DSN is unset or renamed, Sentry is
  # tree-shaken, the module imports nothing and Astro writes it into the page
  # as an inline <script type="module"> — so a check that required
  # /_astro/*.js would blame the page for not rendering, which is the wrong
  # diagnosis for the failure this exists to catch. Read both.
  while IFS= read -r script; do
    [[ -n $script ]] || continue
    scripts+=("$script")
  done < <(grep -oE '/(_astro|assets)/[^"[:space:]>]+\.js' "$BODY_FILE" | sort -u || true)
  : >"$outfile"
  inline=$(python3 -I -c '
import re, sys
html = open(sys.argv[1], encoding="utf-8", errors="replace").read()
bodies = re.findall(r"<script type=\"?module\"?>(.*?)</script>", html, re.S)
open(sys.argv[2], "a", encoding="utf-8").write("\n".join(bodies))
print(len(bodies))
' "$BODY_FILE" "$outfile") || inline=0
  rm -f "$BODY_FILE"
  if (( ${#scripts[@]} == 0 && inline == 0 )); then
    printf 'could not find a /_astro/*.js bundle or an inline module script on %s — the page did not render as expected\n' "$url"
    return 1
  fi
  for script in "${scripts[@]}"; do
    if ! fetch_body "${BASE_URL}${script}"; then
      return 1
    fi
    cat "$BODY_FILE" >>"$outfile"
    rm -f "$BODY_FILE"
  done
  SENTRY_LABEL="${scripts[*]}"
  (( inline == 0 )) || SENTRY_LABEL="${SENTRY_LABEL:+$SENTRY_LABEL + }${inline} inline module script(s) on /"
  return 0
}

# --assert-sentry-bundle <js-file> — run sentry_bundle_verdict against a local
# copy or fixture. Does not fetch production. Exit 0 pass, 1 fail.
assert_sentry_bundle_file() {
  local path=$1 detail
  [[ -n $path ]] || arg_error "--assert-sentry-bundle requires a path to a JavaScript bundle"
  [[ -f $path && -r $path ]] || arg_error "bundle file is not readable: \"$path\""
  if detail=$(sentry_bundle_verdict "$path" "$path"); then
    log "PASS  $detail"
    return 0
  fi
  log "FAIL  $detail"
  return 1
}

# tls_expiry_ok <expiry-epoch> <min-days> [now-epoch]
# The TLS expiry POLICY in isolation: is the certificate still valid MORE THAN
# min_days out from now? Extracted from check_tls so --self-test can drive both
# directions without a network — the handshake half of check_tls needs a real
# trust store, which a local fixture cannot provide. Returns 0 when the expiry
# clears the threshold, 1 when it does not.
tls_expiry_ok() {
  local expiry_epoch=$1 min_days=$2 now_epoch=${3:-$(date +%s)}
  (( expiry_epoch > now_epoch + min_days * 86400 ))
}

parse_tls_expiry() {
  python3 - "${1#notAfter=}" <<'PY' 2>/dev/null
import datetime, email.utils, sys
raw = sys.argv[1].strip()
for fmt in ("%b %d %H:%M:%S %Y %Z", "%b %d %H:%M:%S %Y GMT"):
    try:
        dt = datetime.datetime.strptime(raw, fmt).replace(tzinfo=datetime.timezone.utc)
        print(int(dt.timestamp()))
        sys.exit(0)
    except ValueError:
        pass
dt = email.utils.parsedate_to_datetime(raw)
if dt.tzinfo is None:
    dt = dt.replace(tzinfo=datetime.timezone.utc)
print(int(dt.timestamp()))
PY
}

check_tls() {
  # -verify_return_error makes s_client exit non-zero unless the presented
  # chain verifies against the system trust store (expiry, wrong host and
  # untrusted roots all land here).
  local endline expiry_iso expiry_epoch now_epoch days_left
  local tls_target="$HOST_PORT"
  case "$tls_target" in
    *:*) : ;;                 # explicit port already present
    *)  tls_target="${tls_target}:443" ;;
  esac
  if ! endline=$(printf '' | openssl s_client -servername "$HOST" -connect "$tls_target" -verify_return_error 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null); then
    printf 'TLS handshake with %s failed or the certificate chain could not be verified against system roots — expired, misnamed or untrusted certificate\n' "$tls_target"
    return 1
  fi
  expiry_iso=${endline#notAfter=}
  expiry_epoch=$(parse_tls_expiry "$endline") || {
    printf 'could not parse certificate expiry date \"%s\" for %s\n' "$expiry_iso" "$HOST"
    return 1
  }
  now_epoch=$(date +%s)
  days_left=$(( (expiry_epoch - now_epoch) / 86400 ))
  if ! tls_expiry_ok "$expiry_epoch" "$TLS_MIN_DAYS" "$now_epoch"; then
    printf 'certificate for %s expires %s — only %s day(s) out, renewal threshold is MORE THAN %s days\n' \
      "$HOST" "$expiry_iso" "$days_left" "$TLS_MIN_DAYS"
    return 1
  fi
  printf 'certificate for %s is trusted and expires %s (%s days out, threshold >%s)\n' \
    "$HOST" "$expiry_iso" "$days_left" "$TLS_MIN_DAYS"
}

# Confirm THIS MACHINE can do the job before asserting anything about the site.
#
# Every probe needs temp files. If the temp filesystem is out of space or
# inodes, mktemp returns empty, redirections fail, and curl gets blamed — the
# run then reports "page / answers 200 — gave up after 90s" about a perfectly
# healthy site. A false production incident, reached by retrying a condition
# that retrying cannot fix.
#
# It has to be checked HERE rather than at each call site: the probes run
# inside command substitutions, so an `exit` in one of them kills the subshell
# and the run carries on regardless. Verified against a real /tmp inode
# exhaustion on the build box, 2026-08-22.
#
# The directory itself is created (and its failure handled) up front, before
# main; this preflight additionally proves files can be WRITTEN there.
preflight() {
  local probe
  probe=$(need_tmp)
  if ! printf 'probe\n' >"$probe" 2>/dev/null; then
    rm -f "$probe"
    printf 'FATAL: %s is not writable — nothing has been checked.\n' "${TMPDIR:-/tmp}" >&2
    exit 3
  fi
  rm -f "$probe"
}

# --- self-test ------------------------------------------------------------
#
# `--self-test` proves the checker itself can still fail AND can still pass.
# A check that can no longer fail is worse than no check: deploy.yml and
# the production timer both call THIS script, so a silently-green check mutes the deploy
# gate and the uptime monitor at once (measured defect, 2026-08-30). A check
# that can never succeed is as broken, and a dead-address self-test cannot see
# it — a red check against a dead address looks identical to a correct one.
#
# Each independently-failable assertion gets an isolated FAIL fixture and a
# passing control on a server bound to 127.0.0.1 only (never 0.0.0.0 — this box
# is shared). A permanently-green assertion fails the first direction; a
# permanently-red assertion fails the second.
#
# The TLS check's trust-chain half (openssl s_client against system roots)
# cannot have both directions faked locally: a self-signed fixture is,
# correctly, untrusted. Date parsing and the strict TLS_MIN_DAYS boundary are
# driven locally; trust-chain verification remains live-only and is exercised
# by deploy.yml, the production timer and every ordinary production run.

find_free_port() {
  python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()'
}

# start_fixture_server <port> — write and launch the local fixture server.
start_fixture_server() {
  local server_file=$RUN_TMP_DIR/selftest-server.py
  cat >"$server_file" <<'PY'
import http.server, json, os, sys
SCENARIO = os.environ["SELFTEST_SCENARIO"]
def load():
    with open(SCENARIO, encoding="utf-8") as fh:
        return json.load(fh)
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        sc = load()
        entry = sc.get("routes", {}).get(self.path, sc.get("default", {"status": 404, "body": ""}))
        body = entry.get("body", "").encode("utf-8")
        self.send_response(int(entry.get("status", 200)))
        headers = dict(entry.get("headers", {}))
        self.send_header("Content-Type", headers.pop("Content-Type", "text/plain; charset=utf-8"))
        self.send_header("Content-Length", str(entry.get("declared_length", len(body))))
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)
        if "declared_length" in entry:
            self.close_connection = True
    def do_POST(self):
        sc = load()
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        routes = sc.get("routes", {})
        key = f"POST {self.path} {self.headers.get('Origin', '')}"
        entry = routes.get(key, routes.get(f"POST {self.path}", sc.get("default", {"status": 404, "body": ""})))
        body = entry.get("body", "").encode("utf-8")
        self.send_response(int(entry.get("status", 200)))
        headers = dict(entry.get("headers", {}))
        self.send_header("Content-Type", headers.pop("Content-Type", "text/plain; charset=utf-8"))
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args):
        pass
http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
PY
  SELFTEST_SCENARIO=$RUN_TMP_DIR/selftest-scenario.json
  export SELFTEST_SCENARIO
  printf '{"routes":{},"default":{"status":404,"body":""}}\n' >"$SELFTEST_SCENARIO"
  python3 "$server_file" "$1" &
  SELFTEST_SERVER_PID=$!
}

# self_test_scenario <json> — replace the fixture server's response map. The
# server re-reads this file on every request, so one server serves all 18
# fixtures in turn without a restart.
self_test_scenario() {
  printf '%s\n' "$1" >"$SELFTEST_SCENARIO"
}

self_test_route_scenario() {
  local route=$1 status=$2 body=$3 declared_length=${4:-}
  body=${body//\\/\\\\}
  body=${body//\"/\\\"}
  body=${body//$'\n'/\\n}
  if [[ -n $declared_length ]]; then
    printf '{"routes":{"%s":{"status":%s,"body":"%s","declared_length":%s}},"default":{"status":404,"body":""}}\n' \
      "$route" "$status" "$body" "$declared_length" >"$SELFTEST_SCENARIO"
  else
    printf '{"routes":{"%s":{"status":%s,"body":"%s"}},"default":{"status":404,"body":""}}\n' \
      "$route" "$status" "$body" >"$SELFTEST_SCENARIO"
  fi
}

# self_test_redirect_domains_scenario <mutation> — both REDIRECT_DOMAINS names
# answer as production does under ${BASE_URL}/http/<name> and /https/<name>;
# <mutation> breaks one rule on the last name ("none" is the control).
self_test_redirect_domains_scenario() {
  python3 - "$1" "$REDIRECT_PROBE" "${REDIRECT_DOMAINS[@]}" >"$SELFTEST_SCENARIO" <<'PY'
import json, sys
mutation, probe, names = sys.argv[1], sys.argv[2], sys.argv[3:]
routes = {}
for i, name in enumerate(names):
    broken = mutation if i == len(names) - 1 else "none"
    upgrade = "https://automancer.uk" + probe if broken == "skips_upgrade" else f"https://{name}{probe}"
    target = "https://automancer.uk/contact/" if broken == "drops_query" else "https://automancer.uk" + probe
    hsts = {
        "short_hsts": "max-age=15552000; includeSubDomains",
        "no_subdomains": "max-age=31536000",
    }.get(broken, "max-age=31536000; includeSubDomains")
    https_headers = {"Location": target}
    if broken != "no_hsts":
        https_headers["Strict-Transport-Security"] = hsts
    routes[f"/http/{name}{probe}"] = {"status": 301, "body": "", "headers": {"Location": upgrade}}
    routes[f"/https/{name}{probe}"] = {"status": 301, "body": "", "headers": https_headers}
print(json.dumps({"routes": routes, "default": {"status": 404, "body": ""}}))
PY
}

# self_test_pages_scenario <mutation> — a small published site for
# check_published_pages: a sitemap with every ROUTES page plus /work/a/,
# a matching /api/pages.json with Markdown twins, every URL served with its
# content type. <mutation> breaks exactly one rule; "none" is the control.
self_test_pages_scenario() {
  python3 - "$1" "${ROUTES[*]}" >"$SELFTEST_SCENARIO" <<'PY'
import json, sys
mutation = sys.argv[1]
core = [r if r.endswith("/") else r + "/" for r in sys.argv[2].split()]
site = "https://automancer.uk"
pages = core + ["/work/a/"]
if mutation == "core_missing":
    pages = [p for p in pages if p != "/releases/"]
html = {"Content-Type": "text/html; charset=utf-8"}
md = {"Content-Type": "text/markdown; charset=utf-8"}
def twin(p):
    return None if p in ("/privacy/", "/terms/") else ("/index.md" if p == "/" else p.rstrip("/") + ".md")
listed = [p for p in pages if p != "/developers/"]
if mutation == "pages_extra":
    listed.append("/work/extra/")
routes = {
    "/sitemap-index.xml": {"body": f"<sitemapindex><sitemap><loc>{site}/sitemap-0.xml</loc></sitemap></sitemapindex>"},
    "/sitemap-0.xml": {"body": "<urlset>" + "".join(f"<url><loc>{site}{p}</loc></url>" for p in pages) + "</urlset>"},
    "/api/pages.json": {"body": json.dumps({"pages": [{"url": site + p, "markdownUrl": site + twin(p) if twin(p) else None} for p in listed]})},
}
for p in pages + ["/work/extra/"]:
    routes[p] = {"body": "<html>page</html>", "headers": html}
    if twin(p):
        routes[twin(p)] = {"body": "# twin", "headers": md}
if mutation == "page_404":
    routes["/work/a/"] = {"status": 404, "body": "missing", "headers": html}
elif mutation == "page_redirect":
    routes["/work/a/"] = {"status": 301, "body": "", "headers": {"Location": "/work/extra/"}}
elif mutation == "twin_404":
    routes["/work/a.md"] = {"status": 404, "body": "missing", "headers": md}
elif mutation == "twin_html":
    routes["/work/a.md"] = {"body": "<html>not the twin</html>", "headers": html}
elif mutation == "not_json":
    routes["/api/pages.json"] = {"body": "<html>a Pages error page</html>"}
elif mutation not in ("none", "pages_extra", "core_missing"):
    sys.exit(f"unknown mutation {mutation}")
print(json.dumps({"routes": routes, "default": {"status": 404, "body": ""}}))
PY
}

# self_test_no_mail_scenario <mutation> — DNS-over-HTTPS JSON answers for every
# NO_MAIL_DOMAINS entry, served at /dns-query?name=…&type=…. TXT data comes
# quoted (as Cloudflare's resolver sends it) for the apex and bare (as Google's
# does) for _dmarc, so the control reads both. <mutation> breaks one rule; "none"
# is the control.
self_test_no_mail_scenario() {
  python3 - "$1" "${NO_MAIL_DOMAINS[@]}" >"$SELFTEST_SCENARIO" <<'PY'
import json, sys
mutation, domains = sys.argv[1], sys.argv[2:]
def answer(name, rtype, data, status=0):
    code = {"MX": 15, "TXT": 16}[rtype]
    return {"body": json.dumps({"Status": status, "Answer": [{"name": name, "type": code, "data": d} for d in data]}),
            "headers": {"Content-Type": "application/dns-json"}}
routes = {}
for d in domains:
    mx = {"mx_absent": [], "mx_real": ["10 mail.example."]}.get(mutation, ["0 ."])
    txt = ['"google-site-verification=x"'] + {
        "spf_softfail": ['"v=spf1 ~all"'],
        "spf_twice": ['"v=spf1 -all"', '"v=spf1 include:_spf.google.com -all"'],
    }.get(mutation, ['"v=spf1" " -all"'])
    dmarc = {
        "dmarc_absent": [],
        "dmarc_none": ["v=DMARC1; p=none"],
        "dmarc_sp_none": ["v=DMARC1; p=reject; sp=none"],
    }.get(mutation, ["v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s"])
    routes[f"/dns-query?name={d}&type=MX"] = answer(d, "MX", mx)
    routes[f"/dns-query?name={d}&type=TXT"] = answer(d, "TXT", txt, 2 if mutation == "servfail" else 0)
    routes[f"/dns-query?name=_dmarc.{d}&type=TXT"] = answer(f"_dmarc.{d}", "TXT", dmarc)
known = {"none", "mx_absent", "mx_real", "spf_softfail", "spf_twice", "dmarc_absent", "dmarc_none", "dmarc_sp_none", "servfail"}
if mutation not in known:
    sys.exit(f"unknown mutation {mutation}")
print(json.dumps({"routes": routes, "default": {"status": 404, "body": ""}}))
PY
}

# self_test_caa_scenario <mutation> — DNS-over-HTTPS CAA answers for every
# CAA_DOMAINS entry, as Cloudflare's resolver sends them (our three issue
# records plus the issuers Cloudflare adds, signed). The second domain answers
# in RFC 3597 hex, as a resolver that does not decode CAA would. <mutation>
# breaks one rule; "none" is the control.
self_test_caa_scenario() {
  python3 - "$1" "${CAA_DOMAINS[@]}" >"$SELFTEST_SCENARIO" <<'PY'
import json, sys
mutation, domains = sys.argv[1], sys.argv[2:]
known = {"none", "absent", "extra_ca", "extra_wild", "missing_required", "unsigned", "critical", "servfail"}
if mutation not in known:
    sys.exit(f"unknown mutation {mutation}")
def hexform(flags, tag, value):
    b = bytes([flags, len(tag)]) + tag.encode() + value.encode()
    return f"\\# {len(b)} {b.hex()}"
routes = {}
for i, d in enumerate(domains):
    recs = [(0, "issue", ca) for ca in ("comodoca.com", "digicert.com; cansignhttpexchanges=yes", "letsencrypt.org", "pki.goog; cansignhttpexchanges=yes", "ssl.com")]
    recs += [(0, "issuewild", v) for _, _, v in recs]
    if i == 0:
        if mutation == "absent":
            recs = []
        if mutation == "extra_ca":
            recs.append((0, "issue", "buypass.com"))
        if mutation == "extra_wild":
            recs.append((0, "issuewild", "buypass.com"))
        if mutation == "missing_required":
            recs = [r for r in recs if not (r[1] == "issue" and r[2] == "pki.goog; cansignhttpexchanges=yes")]
        if mutation == "critical":
            recs.append((128, "tbs", "unknown"))
    data = [hexform(*r) if i == 1 else f'{r[0]} {r[1]} "{r[2]}"' for r in recs]
    routes[f"/dns-query?name={d}&type=CAA"] = {
        "body": json.dumps({"Status": 2 if mutation == "servfail" and i == 1 else 0,
                            "AD": not (mutation == "unsigned" and i == 1),
                            "Answer": [{"name": d, "type": 257, "data": x} for x in data]}),
        "headers": {"Content-Type": "application/dns-json"}}
print(json.dumps({"routes": routes, "default": {"status": 404, "body": ""}}))
PY
}

# self_test_github_dns_scenario <mutation> — DNS-over-HTTPS answers for every
# SITE_NAMES entry: Cloudflare proxy addresses in the control, a GitHub Pages
# address or github.io CNAME in a mutation, a SERVFAIL, or no answer at all.
self_test_github_dns_scenario() {
  python3 - "$1" "${SITE_NAMES[@]}" >"$SELFTEST_SCENARIO" <<'PY'
import json, sys
mutation, names = sys.argv[1], sys.argv[2:]
known = {"none", "apex_github_ip", "www_github_cname", "apex_github_ipv6", "servfail", "empty"}
if mutation not in known:
    sys.exit(f"unknown mutation {mutation}")
CODE = {"A": 1, "AAAA": 28, "CNAME": 5}
routes = {}
for i, n in enumerate(names):
    ans = {"A": ["104.21.9.246", "172.67.189.212"], "AAAA": ["2606:4700:3030::ac43:bdd4"], "CNAME": []}
    if mutation == "apex_github_ip" and i == 0:
        ans["A"].append("185.199.110.153")
    if mutation == "apex_github_ipv6" and i == 0:
        ans["AAAA"] = ["2606:50c0:8001::153"]
    if mutation == "www_github_cname" and i == 1:
        ans = {"A": ["185.199.108.153"], "AAAA": [], "CNAME": ["waseemilyas.github.io."]}
    if mutation == "empty" and i == 1:
        ans = {"A": [], "AAAA": [], "CNAME": []}
    for t, data in ans.items():
        status = 2 if mutation == "servfail" and t == "AAAA" else 0
        routes[f"/dns-query?name={n}&type={t}"] = {
            "body": json.dumps({"Status": status, "Answer": [{"name": n, "type": CODE[t], "data": d} for d in data]}),
            "headers": {"Content-Type": "application/dns-json"}}
print(json.dumps({"routes": routes, "default": {"status": 404, "body": ""}}))
PY
}

# self_test_mail_tls_scenario <mutation> — the MTA-STS policy at
# /.well-known/mta-sts.txt and DNS-over-HTTPS answers for MAIL_DOMAIN's MX,
# _mta-sts and _smtp._tls TXT, as production serves them. The policy's id is
# derived from the served bytes, as mtaStsId does. <mutation> breaks one rule;
# "none" is the control.
self_test_mail_tls_scenario() {
  python3 - "$1" "$MAIL_DOMAIN" >"$SELFTEST_SCENARIO" <<'PY'
import hashlib, json, sys
mutation, d = sys.argv[1], sys.argv[2]
known = {"none", "missing", "redirected", "html", "mode_none", "stale_id", "mx_uncovered", "no_tlsrpt", "sts_twice", "servfail"}
if mutation not in known:
    sys.exit(f"unknown mutation {mutation}")
mode = "none" if mutation == "mode_none" else "testing"
policy = f"version: STSv1\r\nmode: {mode}\r\nmx: aspmx.l.google.com\r\nmx: *.aspmx.l.google.com\r\nmax_age: 604800\r\n"
pid = hashlib.sha256(policy.encode()).hexdigest()[:32]
def answer(name, rtype, data, status=0):
    code = {"MX": 15, "TXT": 16}[rtype]
    return {"body": json.dumps({"Status": status, "Answer": [{"name": name, "type": code, "data": x} for x in data]}),
            "headers": {"Content-Type": "application/dns-json"}}
served = {
    "missing": {"status": 404, "body": "Not found\n"},
    "redirected": {"status": 301, "body": "", "headers": {"Location": "https://example.com/mta-sts.txt"}},
    "html": {"status": 200, "body": policy, "headers": {"Content-Type": "text/html; charset=utf-8"}},
}.get(mutation, {"status": 200, "body": policy, "headers": {"Content-Type": "text/plain; charset=utf-8"}})
mx = ["1 aspmx.l.google.com.", "5 alt1.aspmx.l.google.com."] + (["10 mail.example.com."] if mutation == "mx_uncovered" else [])
sts = [f'"v=STSv1; id={"0" * 32 if mutation == "stale_id" else pid}"'] + ([f'"v=STSv1; id={pid}x"'] if mutation == "sts_twice" else [])
rpt = [] if mutation == "no_tlsrpt" else ["v=TLSRPTv1; rua=mailto:tls-reports@example.com"]
routes = {
    "/.well-known/mta-sts.txt": served,
    f"/dns-query?name={d}&type=MX": answer(d, "MX", mx, 2 if mutation == "servfail" else 0),
    f"/dns-query?name=_mta-sts.{d}&type=TXT": answer(f"_mta-sts.{d}", "TXT", sts),
    f"/dns-query?name=_smtp._tls.{d}&type=TXT": answer(f"_smtp._tls.{d}", "TXT", rpt),
}
print(json.dumps({"routes": routes, "default": {"status": 404, "body": ""}}))
PY
}

# self_test_expect <expected> <label> <fn> [args...]
# Run one check directly (no poll_check retry budget) and assert its result is
# the expected direction. Records a failure in SELF_TEST_FAILURES and always
# returns 0 so a red direction never aborts the whole self-test under set -e.
self_test_expect() {
  local expected=$1 label=$2 fn=$3
  shift 3
  local detail rc=0 first
  SELF_TEST_DIRECTIONS[$label]+="$expected "
  SELF_TEST_CHECKS[$fn]=1
  if detail=$("$fn" "$@" 2>&1); then rc=0; else rc=$?; fi
  first=$(printf '%s\n' "$detail" | head -1)
  [[ -n $first ]] || first='(no output)'
  if [[ $expected == fail ]]; then
    if (( rc == 0 )); then
      log "SELFTEST FAIL  ${label} — expected to FAIL but PASSED: ${first}"
      SELF_TEST_FAILURES+=("${label} (fail direction)")
    else
      log "SELFTEST PASS  ${label} — fails as it must: ${first}"
    fi
  else
    if (( rc != 0 )); then
      log "SELFTEST FAIL  ${label} — expected to PASS but FAILED: ${first}"
      SELF_TEST_FAILURES+=("${label} (pass direction)")
    else
      log "SELFTEST PASS  ${label} — passes as it must: ${first}"
    fi
  fi
}

self_test() {
  local port server_ready i pid canonical_url security_valid security_body
  port=$(find_free_port) || { printf 'SELF-TEST FATAL: cannot find a free local port\n' >&2; exit 3; }
  start_fixture_server "$port"

  server_ready=0
  for i in $(seq 1 50); do
    if curl -sS -o /dev/null --max-time 2 "http://127.0.0.1:${port}/" 2>/dev/null; then
      server_ready=1
      break
    fi
    sleep 0.1
  done
  if (( server_ready == 0 )); then
    printf 'SELF-TEST FATAL: fixture server on 127.0.0.1:%s did not come up\n' "$port" >&2
    exit 3
  fi

  BASE_URL="http://127.0.0.1:${port}"
  HOST='127.0.0.1'
  HOST_PORT="127.0.0.1:${port}"

  log "Self-test: driving each assertion to fail and to pass on ${BASE_URL}"
  log "(fixtures use 127.0.0.1 only; the TLS trust-chain assertion remains live-only)"
  log ""

  # Shared HTTP assertions: exercise each implementation branch once, not once per caller.
  self_test_route_scenario "/" 200 "short" 100
  self_test_expect fail "HTTP status probe completes its transfer" probe_status "${BASE_URL}/" 200
  self_test_route_scenario "/" 200 "complete"
  self_test_expect pass "HTTP status probe completes its transfer" probe_status "${BASE_URL}/" 200

  self_test_route_scenario "/" 418 "teapot"
  self_test_expect fail "HTTP status probe enforces the expected final status" probe_status "${BASE_URL}/" 200
  self_test_route_scenario "/" 200 "ok"
  self_test_expect pass "HTTP status probe enforces the expected final status" probe_status "${BASE_URL}/" 200

  # Every published page and twin. Each mutation breaks one rule; the
  # untouched site is the passing control for all of them.
  local mutation label
  for mutation in page_404 page_redirect twin_404 twin_html pages_extra core_missing not_json; do
    case $mutation in
      page_404) label="every sitemap page answers 200" ;;
      page_redirect) label="a listed page answers without a redirect" ;;
      twin_404) label="every Markdown twin answers 200" ;;
      twin_html) label="a Markdown twin is served as text/markdown" ;;
      pages_extra) label="/api/pages.json lists no page the sitemap omits" ;;
      core_missing) label="every core page stays in the sitemap" ;;
      not_json) label="/api/pages.json is the page index" ;;
    esac
    self_test_pages_scenario "$mutation"
    self_test_expect fail "$label" check_published_pages
    self_test_pages_scenario none
    self_test_expect pass "$label" check_published_pages
  done

  self_test_scenario '{"routes":{},"default":{"status":200,"body":"soft 404 page"}}'
  self_test_expect fail "unknown-path check requires a real HTTP 404" check_not_found
  self_test_scenario '{"routes":{},"default":{"status":404,"body":""}}'
  self_test_expect pass "unknown-path check requires a real HTTP 404" check_not_found

  self_test_route_scenario "/body" 200 "short" 100
  self_test_expect fail "body fetch completes its transfer" fetch_body "${BASE_URL}/body"
  self_test_route_scenario "/body" 200 "complete"
  self_test_expect pass "body fetch completes its transfer" fetch_body "${BASE_URL}/body"

  self_test_route_scenario "/body" 404 "complete"
  self_test_expect fail "body fetch requires HTTP 200" fetch_body "${BASE_URL}/body"
  self_test_route_scenario "/body" 200 "complete"
  self_test_expect pass "body fetch requires HTTP 200" fetch_body "${BASE_URL}/body"

  # Content assertions. Every fail fixture changes one rule from its valid control.
  self_test_route_scenario "/llms.txt" 200 ""
  self_test_expect fail "llms.txt body is non-empty" check_llms_txt
  self_test_route_scenario "/llms.txt" 200 "# automancer"
  self_test_expect pass "llms.txt body is non-empty" check_llms_txt

  self_test_route_scenario "/sitemap-index.xml" 200 "this is not xml"
  self_test_expect fail "sitemap is well-formed XML" check_sitemap
  self_test_scenario '{"routes":{"/sitemap-index.xml":{"status":200,"body":"<sitemapindex><sitemap><loc>https://automancer.uk/sitemap-0.xml</loc></sitemap></sitemapindex>"},"/sitemap-0.xml":{"status":200,"body":"not xml"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "sitemap's child sitemaps parse" check_sitemap
  self_test_scenario '{"routes":{"/sitemap-index.xml":{"status":200,"body":"<sitemapindex><sitemap><loc>https://automancer.uk/sitemap-0.xml</loc></sitemap></sitemapindex>"},"/sitemap-0.xml":{"status":200,"body":"<urlset></urlset>"}},"default":{"status":404,"body":""}}'
  self_test_expect pass "sitemap is well-formed XML" check_sitemap
  self_test_expect pass "sitemap's child sitemaps parse" check_sitemap

  self_test_scenario '{"routes":{"/api/index.json":{"status":200,"body":"{\"endpoints\":[{\"path\":\"/api/a.json\"}]}"},"/api/a.json":{"status":200,"body":"<html>a Pages error page</html>"},"/openapi.json":{"status":200,"body":"{}"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "every listed API endpoint serves JSON" check_api_surface
  self_test_scenario '{"routes":{"/api/index.json":{"status":200,"body":"{\"endpoints\":[{\"path\":\"/api/a.json\"}]}"},"/api/a.json":{"status":200,"body":"{}"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "openapi.json is part of the API surface" check_api_surface
  self_test_scenario '{"routes":{"/api/index.json":{"status":200,"body":"{\"endpoints\":[{\"path\":\"/api/a.json\"}]}"},"/api/a.json":{"status":200,"body":"{}"},"/openapi.json":{"status":200,"body":"{}"}},"default":{"status":404,"body":""}}'
  self_test_expect pass "every listed API endpoint serves JSON" check_api_surface
  self_test_expect pass "openapi.json is part of the API surface" check_api_surface

  self_test_route_scenario "/.well-known/security.txt" 200 "x"
  self_test_expect fail "the /.well-known/ copies are all served" check_well_known
  printf '{"routes":{%s},"default":{"status":404,"body":""}}\n' \
    "$(printf '"%s":{"status":200,"body":"x"},' "${WELL_KNOWN_PATHS[@]}" | sed 's/,$//')" >"$SELFTEST_SCENARIO"
  self_test_expect pass "the /.well-known/ copies are all served" check_well_known

  local secure
  secure=$(python3 -c 'import json, sys; print(json.dumps(dict(e.split(": ", 1) for e in sys.argv[1:])))' "${SECURITY_HEADERS[@]}")
  self_test_scenario '{"routes":{"/":{"status":200,"body":"ok"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "security headers are sent on pages and on 404s" check_security_headers
  self_test_scenario "{\"routes\":{\"/\":{\"status\":200,\"body\":\"ok\",\"headers\":${secure}}},\"default\":{\"status\":404,\"body\":\"\"}}"
  self_test_expect fail "security headers are sent on pages and on 404s" check_security_headers
  self_test_scenario "{\"routes\":{\"/\":{\"status\":200,\"body\":\"ok\",\"headers\":${secure/max-age=15552000/max-age=0}}},\"default\":{\"status\":404,\"body\":\"\",\"headers\":${secure}}}"
  self_test_expect fail "security header values match exactly" check_security_headers
  self_test_scenario "{\"routes\":{\"/\":{\"status\":200,\"body\":\"ok\",\"headers\":${secure}}},\"default\":{\"status\":404,\"body\":\"\",\"headers\":${secure}}}"
  self_test_expect pass "security headers are sent on pages and on 404s" check_security_headers
  self_test_expect pass "security header values match exactly" check_security_headers
  local reporting
  for reporting in '"NEL":"{\"report_to\":\"cf-nel\",\"max_age\":604800}"' '"Report-To":"{\"group\":\"cf-nel\"}"' '"Reporting-Endpoints":"default=\"https://reports.example/r\""'; do
    self_test_scenario "{\"routes\":{\"/\":{\"status\":200,\"body\":\"ok\",\"headers\":${secure%\}},${reporting}}}},\"default\":{\"status\":404,\"body\":\"\",\"headers\":${secure}}}"
    self_test_expect fail "no response asks the browser to send reports" check_security_headers
  done
  self_test_scenario "{\"routes\":{\"/\":{\"status\":200,\"body\":\"ok\",\"headers\":${secure}}},\"default\":{\"status\":404,\"body\":\"\",\"headers\":${secure}}}"
  self_test_expect pass "no response asks the browser to send reports" check_security_headers

  # Active XML/SVG CSP + legacy stub edge redirects.
  local xml_csp="default-src 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; require-trusted-types-for 'script'; trusted-types 'none'"
  self_test_scenario '{"routes":{"/assets/images/logo.svg":{"status":200,"body":"<svg/>","headers":{"Content-Type":"image/svg+xml","Content-Security-Policy":"frame-ancestors '\''none'\''"}},"/field-notes/rss.xml":{"status":200,"body":"<rss/>","headers":{"Content-Type":"application/xml","Content-Security-Policy":"'"$xml_csp"'"}},"/services.html/index.html":{"status":301,"body":"","headers":{"Location":"https://automancer.uk/services/"}},"//services.html/":{"status":301,"body":"","headers":{"Location":"https://automancer.uk/services/"}}},"default":{"status":404,"body":""}}'
  self_test_expect fail "active SVG and XML responses enforce default-src 'none' and Trusted Types" check_edge_active_surfaces
  self_test_scenario '{"routes":{"/assets/images/logo.svg":{"status":200,"body":"<svg/>","headers":{"Content-Type":"image/svg+xml","Content-Security-Policy":"'"$xml_csp"'"}},"/field-notes/rss.xml":{"status":200,"body":"<rss/>","headers":{"Content-Type":"application/xml","Content-Security-Policy":"'"$xml_csp"'"}},"/services.html/index.html":{"status":200,"body":"<html>stub</html>"},"//services.html/":{"status":301,"body":"","headers":{"Location":"https://automancer.uk/services/"}}},"default":{"status":404,"body":""}}'
  self_test_expect fail "legacy stub paths redirect 301 at the edge instead of serving static HTML" check_edge_active_surfaces
  self_test_scenario '{"routes":{"/assets/images/logo.svg":{"status":200,"body":"<svg/>","headers":{"Content-Type":"image/svg+xml","Content-Security-Policy":"'"$xml_csp"'"}},"/field-notes/rss.xml":{"status":200,"body":"<rss/>","headers":{"Content-Type":"application/xml","Content-Security-Policy":"'"$xml_csp"'"}},"/services.html/index.html":{"status":301,"body":"","headers":{"Location":"https://automancer.uk/services/"}},"/services.html/":{"status":301,"body":"","headers":{"Location":"https://automancer.uk/services/"}},"//services.html/":{"status":301,"body":"","headers":{"Location":"https://automancer.uk/services/"}}},"default":{"status":404,"body":""}}'
  self_test_expect pass "active SVG and XML responses enforce default-src 'none' and Trusted Types" check_edge_active_surfaces
  self_test_expect pass "legacy stub paths redirect 301 at the edge instead of serving static HTML" check_edge_active_surfaces

  # Served page <meta> CSP + Trusted Types + connect-src of this site alone.
  local base_csp="default-src 'none'; connect-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'self'; require-trusted-types-for 'script'; trusted-types 'none'; script-src 'self'; script-src-attr 'none'"
  local contact_csp="default-src 'none'; connect-src 'self' https://api.automancer.uk; img-src 'self' data:; font-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'self'; require-trusted-types-for 'script'; trusted-types 'none'; frame-src https://check.automancer.uk; script-src 'self'; script-src-attr 'none'"
  local dsn_js='const dsn="https://0123456789abcdef0123456789abcdef@o4511673494732800.ingest.de.sentry.io/4511769898647632"'
  python3 - "$SELFTEST_SCENARIO" "$base_csp" "$contact_csp" "$dsn_js" <<'PY'
import json, sys
out, base_csp, contact_csp, dsn_js = sys.argv[1:5]
open(out, "w").write(json.dumps({
  "routes": {
    "/": {"status": 200, "body": f'<html><head></head><body><script src="/_astro/app.js"></script></body></html>'},
    "/contact/": {"status": 200, "body": f'<html><head><meta http-equiv="content-security-policy" content="{contact_csp}"></head></html>'},
    "/_astro/app.js": {"status": 200, "body": dsn_js},
  },
  "default": {"status": 404, "body": f'<html><head><meta http-equiv="content-security-policy" content="{base_csp}"></head></html>'},
}))
PY
  self_test_expect fail "served pages carry <meta http-equiv=content-security-policy>" check_page_csp
  python3 - "$SELFTEST_SCENARIO" "${base_csp/connect-src/connect-src https://o4511673494732800.ingest.de.sentry.io}" "$contact_csp" "$dsn_js" <<'PY'
import json, sys
out, bad_csp, contact_csp, dsn_js = sys.argv[1:5]
open(out, "w").write(json.dumps({
  "routes": {
    "/": {"status": 200, "body": f'<html><head><meta http-equiv="content-security-policy" content="{bad_csp}"></head><body><script src="/_astro/app.js"></script></body></html>'},
    "/contact/": {"status": 200, "body": f'<html><head><meta http-equiv="content-security-policy" content="{contact_csp}"></head></html>'},
    "/_astro/app.js": {"status": 200, "body": dsn_js},
  },
  "default": {"status": 404, "body": f'<html><head><meta http-equiv="content-security-policy" content="{bad_csp}"></head></html>'},
}))
PY
  self_test_expect fail "served page connect-src keeps the bundled Sentry DSN origin out" check_page_csp
  python3 - "$SELFTEST_SCENARIO" "$base_csp" "$contact_csp" "$dsn_js" <<'PY'
import json, sys
out, base_csp, contact_csp, dsn_js = sys.argv[1:5]
open(out, "w").write(json.dumps({
  "routes": {
    "/": {"status": 200, "body": f'<html><head><meta http-equiv="content-security-policy" content="{base_csp}"></head><body><script src="/_astro/app.js"></script></body></html>'},
    "/contact/": {"status": 200, "body": f'<html><head><meta http-equiv="content-security-policy" content="{contact_csp}"></head></html>'},
    "/_astro/app.js": {"status": 200, "body": dsn_js},
  },
  "default": {"status": 404, "body": f'<html><head><meta http-equiv="content-security-policy" content="{base_csp}"></head></html>'},
}))
PY
  self_test_expect pass "served pages carry <meta http-equiv=content-security-policy>" check_page_csp
  self_test_expect pass "served page connect-src keeps the bundled Sentry DSN origin out" check_page_csp
  self_test_expect pass "served contact page runs no script from another origin" check_page_csp
  python3 - "$SELFTEST_SCENARIO" <<'PY'
import json, sys
from pathlib import Path

path = Path(sys.argv[1])
scenario = json.loads(path.read_text())
contact = scenario["routes"]["/contact/"]
contact["body"] = contact["body"].replace("script-src 'self';", "script-src 'self' https://challenges.cloudflare.com/turnstile/v0/api.js;")
path.write_text(json.dumps(scenario))
PY
  self_test_expect fail "served contact page runs no script from another origin" check_page_csp

  # The edge Worker's error tunnel refuses another site, another project and batches.
  local problem='"headers":{"Content-Type":"application/problem+json"}'
  self_test_scenario '{"routes":{},"default":{"status":405,"body":"","headers":{"Content-Type":"text/html"}}}'
  self_test_expect fail "the edge Worker holds the error tunnel" check_error_tunnel
  self_test_scenario '{"routes":{"POST /_errors":{"status":200,"body":"{}","headers":{"Content-Type":"application/json"}}},"default":{"status":404,"body":""}}'
  self_test_expect fail "the error tunnel passes nothing on from another site or for another project" check_error_tunnel
  local tunnel_refusals='"POST /_errors https://evil.example":{"status":403,"body":"{}",'"$problem"'},"POST /_errors https://automancer.uk":{"status":400,"body":"{}",'"$problem"'}'
  self_test_scenario '{"routes":{'"$tunnel_refusals"',"POST /_errors?verify=batch https://automancer.uk":{"status":200,"body":"{}"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "the edge Worker refuses a batch of reports" check_error_tunnel
  self_test_scenario '{"routes":{'"$tunnel_refusals"',"POST /_errors?verify=batch https://automancer.uk":{"status":400,"body":"{}",'"$problem"'}},"default":{"status":404,"body":""}}'
  self_test_expect pass "the edge Worker holds the error tunnel" check_error_tunnel
  self_test_expect pass "the error tunnel passes nothing on from another site or for another project" check_error_tunnel
  self_test_expect pass "the edge Worker refuses a batch of reports" check_error_tunnel

  # The Worker signs reports with a key Sentry takes (t24883).
  local signed_route='POST /_errors?verify=signed https://automancer.uk'
  for code in 503 403; do
    self_test_scenario '{"routes":{"'"$signed_route"'":{"status":'"$code"',"body":"{}"}},"default":{"status":404,"body":""}}'
    self_test_expect fail "the edge Worker signs error reports with a key Sentry takes" check_error_tunnel_signs
  done
  self_test_scenario '{"routes":{"'"$signed_route"'":{"status":200,"body":"{}","headers":{"Content-Type":"application/json"}}},"default":{"status":404,"body":""}}'
  self_test_expect pass "the edge Worker signs error reports with a key Sentry takes" check_error_tunnel_signs

  # Only a release workflow clears the edge (t33984, t34473): the hook refuses no token and a forged one.
  local hook_401='{"status":401,"body":"{}","headers":{"Content-Type":"application/problem+json","WWW-Authenticate":"Bearer"}}'
  self_test_scenario '{"routes":{},"default":{"status":404,"body":"","headers":{"Content-Type":"text/html"}}}'
  self_test_expect fail "the release hook is on the live Worker" check_release_hook
  self_test_scenario '{"routes":{"POST /_edge/release":{"status":200,"body":"{}","headers":{"Content-Type":"application/json"}}},"default":{"status":404,"body":""}}'
  self_test_expect fail "the release hook clears the edge for no one without a token" check_release_hook
  self_test_scenario '{"routes":{"POST /_edge/release":'"$hook_401"',"POST /_edge/release?verify=forged":{"status":200,"body":"{}","headers":{"Content-Type":"application/json"}}},"default":{"status":404,"body":""}}'
  self_test_expect fail "the release hook refuses a forged token" check_release_hook
  self_test_scenario '{"routes":{"POST /_edge/release":{"status":401,"body":"{}","headers":{"Content-Type":"application/problem+json"}},"POST /_edge/release?verify=forged":'"$hook_401"'},"default":{"status":404,"body":""}}'
  self_test_expect fail "the release hook asks for a Bearer token" check_release_hook
  self_test_scenario '{"routes":{"POST /_edge/release":'"$hook_401"',"POST /_edge/release?verify=forged":'"$hook_401"'},"default":{"status":404,"body":""}}'
  self_test_expect pass "the release hook is on the live Worker" check_release_hook
  self_test_expect pass "the release hook refuses a forged token" check_release_hook
  self_test_expect pass "the release hook clears the edge for no one without a token" check_release_hook
  self_test_expect pass "the release hook asks for a Bearer token" check_release_hook

  # Sentry refuses the key the page carries (t24883).
  SENTRY_INGEST_URL=$BASE_URL
  local ingest_route="POST /api/${EXPECTED_SENTRY_PROJECT_ID}/envelope/" page_js
  page_js='const dsn="https://0123456789abcdef0123456789abcdef@o4511673494732800.ingest.de.sentry.io/4511769898647632"'
  for code in 200 403; do
    python3 - "$SELFTEST_SCENARIO" "$page_js" "$ingest_route" "$code" <<'PY'
import json, sys
out, js, route, code = sys.argv[1:5]
open(out, "w").write(json.dumps({"routes": {
    "/": {"status": 200, "body": '<html><body><script src="/_astro/app.js"></script></body></html>'},
    "/_astro/app.js": {"status": 200, "body": js},
    route: {"status": int(code), "body": "{}"},
}, "default": {"status": 404, "body": ""}}))
PY
    self_test_expect "$([[ $code == 403 ]] && echo pass || echo fail)" "Sentry refuses the key in the served bundle" check_page_key_refused
  done
  SENTRY_INGEST_URL='https://o4511673494732800.ingest.de.sentry.io'

  DOH_URL="${BASE_URL}/dns-query"
  for mutation in mx_absent mx_real spf_softfail spf_twice dmarc_absent dmarc_none dmarc_sp_none servfail; do
    case $mutation in
      mx_*) label="a no-mail domain publishes the null MX" ;;
      spf_*) label="a no-mail domain publishes only SPF -all" ;;
      dmarc_*) label="a no-mail domain publishes DMARC p=reject" ;;
      servfail) label="an unreadable DNS answer fails the mail check" ;;
    esac
    self_test_no_mail_scenario "$mutation"
    self_test_expect fail "$label" check_no_mail_domains
    self_test_no_mail_scenario none
    self_test_expect pass "$label" check_no_mail_domains
  done

  for mutation in absent extra_ca extra_wild missing_required unsigned critical servfail; do
    case $mutation in
      absent) label="a site domain publishes CAA issue" ;;
      extra_*) label="CAA names only the CAs Cloudflare uses" ;;
      missing_required) label="CAA keeps every CA that issues the zone's certificates" ;;
      unsigned) label="a CAA answer must be DNSSEC-authenticated" ;;
      critical) label="CAA carries no critical property CAs refuse" ;;
      servfail) label="an unreadable DNS answer fails the CAA check" ;;
    esac
    self_test_caa_scenario "$mutation"
    self_test_expect fail "$label" check_caa
    self_test_caa_scenario none
    self_test_expect pass "$label" check_caa
  done

  for mutation in apex_github_ip www_github_cname apex_github_ipv6 servfail empty; do
    case $mutation in
      servfail) label="an unreadable DNS answer fails the GitHub pointer check" ;;
      empty) label="a site name with no address fails the GitHub pointer check" ;;
      *) label="no site name resolves to GitHub Pages" ;;
    esac
    self_test_github_dns_scenario "$mutation"
    self_test_expect fail "$label" check_no_github_dns
    self_test_github_dns_scenario none
    self_test_expect pass "$label" check_no_github_dns
  done

  WWW_URL=$BASE_URL
  local www_want="https://automancer.uk${WWW_PROBE}" www_hsts='"Strict-Transport-Security":"max-age=15552000"'
  self_test_scenario "{\"routes\":{\"${WWW_PROBE}\":{\"status\":404,\"body\":\"Site not found\"}},\"default\":{\"status\":404,\"body\":\"\"}}"
  self_test_expect fail "www answers one 301 to the same address on the apex" check_www_redirect
  self_test_scenario "{\"routes\":{\"${WWW_PROBE}\":{\"status\":301,\"body\":\"\",\"headers\":{\"Location\":\"https://automancer.uk/\",${www_hsts}}}},\"default\":{\"status\":404,\"body\":\"\"}}"
  self_test_expect fail "www answers one 301 to the same address on the apex" check_www_redirect
  self_test_scenario "{\"routes\":{\"${WWW_PROBE}\":{\"status\":301,\"body\":\"\",\"headers\":{\"Location\":\"${www_want}\"}}},\"default\":{\"status\":404,\"body\":\"\"}}"
  self_test_expect fail "the www redirect comes from the Worker" check_www_redirect
  self_test_scenario "{\"routes\":{\"${WWW_PROBE}\":{\"status\":301,\"body\":\"\",\"headers\":{\"Location\":\"${www_want}\",${www_hsts}}}},\"default\":{\"status\":404,\"body\":\"\"}}"
  self_test_expect pass "www answers one 301 to the same address on the apex" check_www_redirect
  self_test_expect pass "the www redirect comes from the Worker" check_www_redirect

  CHECK_URL=$BASE_URL
  local mutation
  for mutation in framed_anywhere connects stale_hash extra_script serves_more wide_features; do
    case $mutation in
      framed_anywhere) label="the security check frame may be framed only by automancer.uk" ;;
      connects) label="the security check frame may connect nowhere" ;;
      stale_hash) label="the security check frame's own script is the one its policy allows" ;;
      extra_script) label="the security check frame runs scripts only from Turnstile's entry point" ;;
      serves_more) label="the check host serves nothing but the frame" ;;
      wide_features) label="the security check frame passes Turnstile only its own browser features" ;;
    esac
    for variant in "$mutation" good; do
      python3 - "$SELFTEST_SCENARIO" "$variant" "$CHECK_PERMISSIONS" <<'PY'
import base64, hashlib, json, sys
out, variant, permissions = sys.argv[1:4]
if variant == "wide_features":
    permissions = "camera=(), microphone=(), geolocation=()"
script = "window.onTurnstileLoad=()=>{};"
digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
if variant == "stale_hash":
    script += "void 0;"
policy = [
    "default-src 'none'",
    f"script-src 'sha256-{digest}' https://challenges.cloudflare.com/turnstile/v0/api.js" + (" https://evil.example/x.js" if variant == "extra_script" else ""),
    "frame-src https://challenges.cloudflare.com",
    "base-uri 'none'", "form-action 'none'",
    "frame-ancestors " + ("*" if variant == "framed_anywhere" else "https://automancer.uk"),
    "require-trusted-types-for 'script'", "trusted-types 'none'",
] + (["connect-src https://exfil.example"] if variant == "connects" else [])
body = f'<!doctype html><html data-parent="https://automancer.uk"><script>{script}</script><script async src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"></script></html>'
missing = {"status": 200, "body": "<html>page</html>", "headers": {"Content-Type": "text/html"}} if variant == "serves_more" else \
    {"status": 404, "body": "Not found", "headers": {"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"}}
open(out, "w").write(json.dumps({
    "routes": {
        "/": {"status": 200, "body": body, "headers": {"Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "; ".join(policy), "Permissions-Policy": permissions}},
        "/contact/": missing,
    },
    "default": {"status": 404, "body": ""},
}))
PY
      if [[ $variant == good ]]; then
        self_test_expect pass "$label" check_security_check_frame
      else
        self_test_expect fail "$label" check_security_check_frame
      fi
    done
  done

  MTA_STS_URL=$BASE_URL
  for mutation in missing redirected html mode_none stale_id mx_uncovered no_tlsrpt sts_twice servfail; do
    case $mutation in
      missing|redirected) label="the MTA-STS policy answers 200 at its own path, with no redirect" ;;
      html) label="the MTA-STS policy is served as text/plain" ;;
      mode_none) label="the MTA-STS policy is in testing or enforce mode" ;;
      stale_id|sts_twice) label="exactly one _mta-sts record, whose id names the served policy" ;;
      mx_uncovered) label="every MX of the mail domain matches the MTA-STS policy" ;;
      no_tlsrpt) label="the mail domain publishes a TLS-RPT address" ;;
      servfail) label="an unreadable DNS answer fails the mail TLS check" ;;
    esac
    self_test_mail_tls_scenario "$mutation"
    self_test_expect fail "$label" check_mail_tls
    self_test_mail_tls_scenario none
    self_test_expect pass "$label" check_mail_tls
  done

  REDIRECT_HTTP_BASE="${BASE_URL}/http/" REDIRECT_HTTPS_BASE="${BASE_URL}/https/"
  for mutation in skips_upgrade drops_query no_hsts short_hsts no_subdomains; do
    case "$mutation" in
      skips_upgrade) label="a redirect domain upgrades plain HTTP on its own name first" ;;
      drops_query) label="a redirect domain keeps the path and query" ;;
      *) label="a redirect domain sends HSTS of a year with includeSubDomains" ;;
    esac
    self_test_redirect_domains_scenario "$mutation"
    self_test_expect fail "$label" check_redirect_domains
    self_test_redirect_domains_scenario none
    self_test_expect pass "$label" check_redirect_domains
  done
  REDIRECT_HTTP_BASE='http://' REDIRECT_HTTPS_BASE='https://'

  self_test_route_scenario "/agent.json" 200 "{ not json"
  self_test_expect fail "agent manifest is valid JSON" check_agent_manifest
  self_test_route_scenario "/agent.json" 200 "{}"
  self_test_expect pass "agent manifest is valid JSON" check_agent_manifest

  self_test_route_scenario "${STABILITY_POLICY_PATH}" 200 "{ not json"
  self_test_expect fail "stability policy is the published document" check_stability_policy
  # Structurally valid JSON that is NOT the policy — the case a parse-only
  # check would wave through.
  self_test_route_scenario "${STABILITY_POLICY_PATH}" 200 '{"schemaVersion":"1.0","effectiveFrom":"2026-10-20","endpointPaths":["/api/stability.json"],"deprecations":[]}'
  self_test_expect fail "stability policy is the published document" check_stability_policy
  # Same payload minus the promise period — also refused.
  self_test_route_scenario "${STABILITY_POLICY_PATH}" 200 '{"schemaVersion":"1.0","effectiveFrom":"2026-10-20","stable":[{"what":"Endpoint paths","detail":"they keep answering"}],"endpointPaths":["/api/stability.json"],"deprecations":[]}'
  self_test_expect fail "stability policy is the published document" check_stability_policy
  self_test_route_scenario "${STABILITY_POLICY_PATH}" 200 '{"schemaVersion":"1.0","effectiveFrom":"2026-10-20","stable":[{"what":"Endpoint paths","detail":"they keep answering"}],"endpointPaths":["/api/stability.json"],"deprecation":{"minimumNoticeDays":90},"deprecations":[]}'
  self_test_expect pass "stability policy is the published document" check_stability_policy

  canonical_url="${BASE_URL}${SECURITY_TXT_PATH}"
  security_valid="Contact: mailto:security@automancer.uk
Expires: 2099-01-01T00:00:00Z
Preferred-Languages: en
Canonical: ${BASE_URL}/.well-known/security.txt
Canonical: ${canonical_url}
"
  HOST='automancer.uk'

  security_body="Expires: 2099-01-01T00:00:00Z
Preferred-Languages: en
Canonical: ${canonical_url}
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt requires Contact" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt requires Contact" check_security_txt

  security_body="Contact: mailto:security@automancer.uk
Preferred-Languages: en
Canonical: ${canonical_url}
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt requires Expires" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt requires Expires" check_security_txt

  security_body="Contact: mailto:security@automancer.uk
Expires: 2099-01-01T00:00:00Z
Canonical: ${canonical_url}
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt requires Preferred-Languages" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt requires Preferred-Languages" check_security_txt

  security_body="Contact: mailto:security@automancer.uk
Expires: 2099-01-01T00:00:00Z
Preferred-Languages: en
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt requires Canonical" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt requires Canonical" check_security_txt

  security_body="Contact: mailto:security@automancer.uk
Expires: not-a-date
Preferred-Languages: en
Canonical: ${canonical_url}
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt Expires is parseable" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt Expires is parseable" check_security_txt

  security_body="Contact: mailto:security@automancer.uk
Expires: 2020-01-01T00:00:00Z
Preferred-Languages: en
Canonical: ${canonical_url}
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt Expires is in the future" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt Expires is in the future" check_security_txt

  HOST='127.0.0.1'
  security_body="Contact: mailto:security@automancer.uk
Expires: 2099-01-01T00:00:00Z
Preferred-Languages: en
Canonical: /security.txt
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt Canonical is an absolute HTTP(S) URL" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt Canonical is an absolute HTTP(S) URL" check_security_txt

  HOST='automancer.uk'
  security_body="Contact: mailto:security@automancer.uk
Expires: 2099-01-01T00:00:00Z
Preferred-Languages: en
Canonical: https://example.com/security.txt
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt Canonical matches the served URL" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt Canonical matches the served URL" check_security_txt

  # The file production served until t23673: only /security.txt listed, so the
  # copy at /.well-known/ was one a reader should not trust.
  security_body="Contact: mailto:security@automancer.uk
Expires: 2099-01-01T00:00:00Z
Preferred-Languages: en
Canonical: ${canonical_url}
"
  self_test_route_scenario "/security.txt" 200 "$security_body"
  self_test_expect fail "security.txt Canonical lists the standard location too" check_security_txt
  self_test_route_scenario "/security.txt" 200 "$security_valid"
  self_test_expect pass "security.txt Canonical lists the standard location too" check_security_txt
  HOST='127.0.0.1'

  self_test_route_scenario "/" 200 "<html><body>nothing to see</body></html>"
  self_test_expect fail "homepage contains its structural anchor" check_homepage_anchor
  self_test_route_scenario "/" 200 "<html><head>${OFFSITE_LOCK_MARK}</style></head><body>Company No. 17060907</body></html>"
  self_test_expect fail "homepage is served without the GitHub Pages lock" check_homepage_anchor
  self_test_route_scenario "/" 200 "<html><body>Company No. 17060907</body></html>"
  self_test_expect pass "homepage contains its structural anchor" check_homepage_anchor
  self_test_expect pass "homepage is served without the GitHub Pages lock" check_homepage_anchor

  EXPECTED_REVISION='abc1234'
  self_test_route_scenario "/" 200 "<html><body>no build marker</body></html>"
  self_test_expect fail "homepage exposes a build revision" check_revision
  self_test_route_scenario "/" 200 "<span>build:</span><b>abc1234</b>"
  self_test_expect pass "homepage exposes a build revision" check_revision

  self_test_route_scenario "/" 200 "<span>build:</span><b>def5678</b>"
  self_test_expect fail "served build revision matches the expected deploy" check_revision
  self_test_route_scenario "/" 200 "<span>build:</span><b>abc1234</b>"
  self_test_expect pass "served build revision matches the expected deploy" check_revision

  # The live edge Worker names its source, and it is this revision's worker.js (t25749).
  local edge_source edge_worker_file=$EDGE_WORKER_FILE
  edge_source=$(edge_source_of "$EDGE_WORKER_FILE")
  self_test_route_scenario "/" 200 "ok"
  self_test_expect fail "the live edge Worker names the source it was deployed from" check_edge_source
  self_test_scenario "{\"routes\":{\"/\":{\"status\":200,\"body\":\"ok\",\"headers\":{\"X-Edge-Source\":\"sha256:$(printf '0%.0s' {1..64})\"}}},\"default\":{\"status\":404,\"body\":\"\"}}"
  self_test_expect fail "the live edge Worker is this revision's ops/edge/worker.js" check_edge_source
  self_test_scenario "{\"routes\":{\"/\":{\"status\":200,\"body\":\"ok\",\"headers\":{\"x-edge-source\":\"${edge_source}\"}}},\"default\":{\"status\":404,\"body\":\"\"}}"
  EDGE_WORKER_FILE=$RUN_TMP_DIR/no-such-worker.js
  self_test_expect fail "the live edge Worker is this revision's ops/edge/worker.js" check_edge_source
  EDGE_WORKER_FILE=$edge_worker_file
  self_test_expect pass "the live edge Worker names the source it was deployed from" check_edge_source
  self_test_expect pass "the live edge Worker is this revision's ops/edge/worker.js" check_edge_source

  # Sentry fixtures carry an ingest HOST + project path, never a key. A full
  # DSN is credential-shaped even when semi-public; these strings are not.
  # The pass-direction project id MUST equal EXPECTED_SENTRY_PROJECT_ID —
  # any other id (including a real sibling project in the same org) is a
  # failure. The wrong-project fixture uses 4511769883574352, which is a
  # different project in org automancer, so "any ingest URL" would pass it.
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<html><body>no bundle reference</body></html>"},"/_astro/app.js":{"status":200,"body":"const dsn=o4511673494732800.ingest.de.sentry.io/4511769898647632"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "homepage exposes an Astro JavaScript bundle" check_sentry_live
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script src=/_astro/app.js></script>"},"/_astro/app.js":{"status":200,"body":"const dsn=o4511673494732800.ingest.de.sentry.io/4511769898647632"}},"default":{"status":404,"body":""}}'
  self_test_expect pass "homepage exposes an Astro JavaScript bundle" check_sentry_live

  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script src=/_astro/app.js></script>"},"/_astro/app.js":{"status":200,"body":"no DSN here"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "bundle contains a Sentry ingest DSN" check_sentry_live
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script src=/_astro/app.js></script>"},"/_astro/app.js":{"status":200,"body":"const dsn=o4511673494732800.ingest.de.sentry.io/4511769898647632"}},"default":{"status":404,"body":""}}'
  self_test_expect pass "bundle contains a Sentry ingest DSN" check_sentry_live

  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script src=/_astro/app.js></script>"},"/_astro/app.js":{"status":200,"body":"const dsn=o4511673494732800.ingest.de.sentry.io/4511769883574352"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "bundle DSN is the expected Sentry project automancer-site" check_sentry_live
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script src=/_astro/app.js></script>"},"/_astro/app.js":{"status":200,"body":"const dsn=o4511673494732800.ingest.de.sentry.io/4511769898647632"}},"default":{"status":404,"body":""}}'
  self_test_expect pass "bundle DSN is the expected Sentry project automancer-site" check_sentry_live

  # Rename case: sentry.ts still reads PUBLIC_AUT_SENTRY_WEB_DSN, so a
  # differently-named CI variable produces a production build with Sentry
  # tree-shaken out, and the page-load module is written into the page. That
  # must fail naming the variable, not "the page did not render".
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script type=module>console.log(1)</script>"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "renamed PUBLIC_AUT_SENTRY_WEB_DSN leaves no ingest DSN" check_sentry_live
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script src=/_astro/app.js></script>"},"/_astro/app.js":{"status":200,"body":"const dsn=o4511673494732800.ingest.de.sentry.io/4511769898647632"}},"default":{"status":404,"body":""}}'
  self_test_expect pass "renamed PUBLIC_AUT_SENTRY_WEB_DSN leaves no ingest DSN" check_sentry_live

  # Preview mode inverts the Sentry assertion. A preview that ships a real DSN
  # would report into the production error budget; a preview built without the
  # variable (the intended state) ships its page-load module inline.
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script src=/_astro/app.js></script>"},"/_astro/app.js":{"status":200,"body":"const dsn=o4511673494732800.ingest.de.sentry.io/4511769898647632"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "preview target serves no Sentry ingest DSN" check_sentry_inert
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script type=module>console.log(1)</script>"}},"default":{"status":404,"body":""}}'
  self_test_expect pass "preview target serves no Sentry ingest DSN" check_sentry_inert
  # An inline module that carries a DSN is caught too.
  self_test_scenario '{"routes":{"/":{"status":200,"body":"<script type=module>const dsn=o4511673494732800.ingest.de.sentry.io/4511769898647632</script>"}},"default":{"status":404,"body":""}}'
  self_test_expect fail "preview target serves no Sentry ingest DSN" check_sentry_inert

  self_test_expect fail "TLS certificate expiry date is parseable" parse_tls_expiry "notAfter=not-a-date"
  self_test_expect pass "TLS certificate expiry date is parseable" parse_tls_expiry "notAfter=Jan 1 00:00:00 2099 GMT"

  self_test_expect fail "TLS certificate expiry is strictly more than ${TLS_MIN_DAYS} days away" \
    tls_expiry_ok "$((2000000000 + TLS_MIN_DAYS * 86400))" "$TLS_MIN_DAYS" 2000000000
  self_test_expect pass "TLS certificate expiry is strictly more than ${TLS_MIN_DAYS} days away" \
    tls_expiry_ok "$((2000000000 + TLS_MIN_DAYS * 86400 + 1))" "$TLS_MIN_DAYS" 2000000000

  # Tear the fixture server down by pid and prove it is gone.
  pid=$SELFTEST_SERVER_PID
  kill "$pid" 2>/dev/null
  SELFTEST_SERVER_PID=''
  for i in $(seq 1 50); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  if kill -0 "$pid" 2>/dev/null; then
    printf 'SELF-TEST FATAL: fixture server (pid %s) refused to stop\n' "$pid" >&2
    exit 3
  fi
  log ""
  log "Fixture server on 127.0.0.1:${port} (pid ${pid}) stopped and gone."

  log ""
  # An assertion only proven in one direction proves nothing about the other.
  for i in "${!SELF_TEST_DIRECTIONS[@]}"; do
    [[ ${SELF_TEST_DIRECTIONS[$i]} == *fail* && ${SELF_TEST_DIRECTIONS[$i]} == *pass* ]] ||
      SELF_TEST_FAILURES+=("${i} (only driven to ${SELF_TEST_DIRECTIONS[$i]% })")
  done
  if (( ${#SELF_TEST_FAILURES[@]} > 0 )); then
    log "SELF-TEST RESULT: ${#SELF_TEST_FAILURES[@]} direction(s) FAILED:"
    for i in "${SELF_TEST_FAILURES[@]}"; do log "  - $i"; done
    exit 1
  fi
  log "SELF-TEST RESULT: all ${#SELF_TEST_DIRECTIONS[@]} locally isolatable assertions across ${#SELF_TEST_CHECKS[@]} checks can fail AND can pass."
}
main() {
  if [[ ${1:-} == '--self-test' ]]; then
    [[ $# -eq 1 ]] || arg_error "--self-test takes no arguments (got $#)"
    preflight
    self_test
    return
  fi
  if [[ ${1:-} == '--assert-sentry-bundle' ]]; then
    [[ $# -eq 2 ]] || arg_error "--assert-sentry-bundle requires exactly one path (got $# arguments)"
    preflight
    assert_sentry_bundle_file "$2"
    return
  fi
  if [[ ${1:-} == '--preview' ]]; then
    PREVIEW_MODE=1
    shift
  fi
  if [[ ${1:-} == '--expected-revision' ]]; then
    [[ $# -ge 2 ]] || arg_error "--expected-revision requires a Git SHA"
    validate_expected_revision "$2"
    shift 2
  fi
  validate_base_url "$@"
  preflight
  log "Verifying ${BASE_URL} (each check retries for up to ${DEADLINE_SECS}s before failing)"
  if (( PREVIEW_MODE )); then
    log "Mode: preview target (non-production) — the Sentry assertion is inverted: this target must serve NO Sentry ingest DSN"
  fi
  log ""

  # A failed check must not abort the run under `set -e`: one red run should
  # report EVERYTHING that is wrong, not just the first thing. poll_check
  # records each failure in FAILED_CHECKS; the summary below decides the
  # exit status.
  #
  # Every independently-failable assertion below has an isolated fail+pass
  # fixture in self_test(). Add an assertion here and add its fixture there.
  if ! poll_check "every published page and its Markdown twin answers 200 directly" check_published_pages; then :; fi
  if ! poll_check "unknown path answers a REAL 404 (not a soft 404)" check_not_found; then :; fi
  if ! poll_check "${LLMS_PATH} answers 200 with a non-empty body" check_llms_txt; then :; fi
  if ! poll_check "${SITEMAP_PATH} answers 200 and parses as XML" check_sitemap; then :; fi
  if ! poll_check "${AGENT_MANIFEST_PATH} answers 200 and parses as JSON" check_agent_manifest; then :; fi
  if ! poll_check "${STABILITY_POLICY_PATH} answers 200 and serves the published policy" check_stability_policy; then :; fi
  if ! poll_check "every /api/index.json endpoint and /openapi.json answer 200 with JSON" check_api_surface; then :; fi
  if ! poll_check "${SECURITY_TXT_PATH} answers 200 and satisfies RFC 9116" check_security_txt; then :; fi
  if ! poll_check "the /.well-known/ copies are served" check_well_known; then :; fi
  if ! poll_check "the edge Worker's security headers are sent on pages, twins and 404s" check_security_headers; then :; fi
  if ! poll_check "active XML/SVG carry default-src 'none' + Trusted Types and legacy stub paths 301 at the edge" check_edge_active_surfaces; then :; fi
  # These checks address production's DNS, mail and redirect domains.
  if (( ! PREVIEW_MODE )); then
    if ! poll_check "${NO_MAIL_DOMAINS[*]} refuses forged mail (null MX, SPF -all, DMARC p=reject)" check_no_mail_domains; then :; fi
    if ! poll_check "${SITE_NAMES[*]} point at no GitHub Pages address" check_no_github_dns; then :; fi
    if ! poll_check "only the CAs in use may issue certificates for ${CAA_DOMAINS[*]} (signed CAA)" check_caa; then :; fi
    if ! poll_check "www.automancer.uk answers one 301 to the apex from the Worker" check_www_redirect; then :; fi
    if ! poll_check "the contact form's security check frame runs only its own script and Turnstile, framed by automancer.uk alone" check_security_check_frame; then :; fi
    if ! poll_check "mail to ${MAIL_DOMAIN} must use TLS: MTA-STS policy covers every MX, its id names the served text, TLS-RPT has an address" check_mail_tls; then :; fi
    if ! poll_check "${REDIRECT_DOMAINS[*]} upgrade to HTTPS on their own name, then 301 to automancer.uk with HSTS" check_redirect_domains; then :; fi
  fi
  if ! poll_check "served HTML pages enforce default-src 'none', Trusted Types and a connect-src of this site alone" check_page_csp; then :; fi
  if ! poll_check "the edge Worker takes error reports at ${ERROR_TUNNEL_PATH} and refuses any not for this site's project" check_error_tunnel; then :; fi
  if (( ! PREVIEW_MODE )); then
    if ! poll_check "the edge Worker signs error reports with a key Sentry takes (SENTRY_KEY)" check_error_tunnel_signs; then :; fi
    if ! poll_check "Sentry refuses the key in the served bundle: only the edge Worker posts into the project" check_page_key_refused; then :; fi
    if ! poll_check "only a release workflow's GitHub token clears the pages kept at the edge (${RELEASE_HOOK_PATH} answers 401 to anyone else)" check_release_hook; then :; fi
  fi
  if ! poll_check "homepage contains structural anchor \"${HOMEPAGE_ANCHOR}\"" check_homepage_anchor; then :; fi
  if [[ -n $EXPECTED_REVISION ]]; then
    if ! poll_check "homepage serves expected build revision ${EXPECTED_REVISION}" check_revision; then :; fi
    if (( ! PREVIEW_MODE )); then
      if ! poll_check "the live edge Worker is ops/edge/worker.js at this revision (${EDGE_SOURCE_HEADER})" check_edge_source; then :; fi
    fi
  fi
  if (( PREVIEW_MODE )); then
    if ! poll_check "error monitoring is deliberately INERT on this non-production target (bundle carries no Sentry DSN)" check_sentry_inert; then :; fi
  else
    if ! poll_check "error monitoring is live on Sentry project ${EXPECTED_SENTRY_PROJECT_SLUG} (${EXPECTED_SENTRY_PROJECT_ID})" check_sentry_live; then :; fi
  fi
  if ! poll_check "TLS certificate valid and expires >${TLS_MIN_DAYS} days out" check_tls; then :; fi

  log ""
  if (( ${#FAILED_CHECKS[@]} > 0 )); then
    log "RESULT: ${#FAILED_CHECKS[@]} check(s) FAILED against ${BASE_URL}:"
    local c
    for c in "${FAILED_CHECKS[@]}"; do
      log "  - $c"
    done
    # Timeouts and DNS failures are often the checking host, not the site:
    # record its pressure so the alert can be told apart (t7527).
    local res
    for res in cpu memory io; do
      [[ -r /proc/pressure/$res ]] && log "  host pressure ${res}: $(head -1 "/proc/pressure/$res")"
    done
    [[ -r /proc/loadavg ]] && log "  host loadavg: $(cat /proc/loadavg)"
    exit 1
  fi
  log "RESULT: all checks passed against ${BASE_URL}"
}

main "$@"
