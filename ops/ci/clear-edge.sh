#!/usr/bin/env bash
# Tell the edge Worker a release is live, so every Cloudflare data centre drops the pages it kept
# from earlier releases (t33984; RELEASE_HOOK in ops/edge/worker.js, docs/DEPLOYMENT.md).
#
# Usage: ops/ci/clear-edge.sh [--again] [site]   (default https://automancer.uk)
#   --again waits until CLEAR_EDGE_SETTLE_SECS (660) after the first clear (CLEARED_EDGE_AT, set
#   by the first clear or, in deploy.yml's follow-up run, passed in), then clears once more.
#   GitHub Pages' own cache (Fastly, max-age=600) can answer the release before for minutes after
#   publishing: on 9 Dec 2026 Vienna, London and Manchester were still fetching
#   pages of the restored-over release 4 minutes after the purge, and a quiet data centre would
#   keep such a copy for its next visitor. The second clear comes after that cache has turned over.
#   Runs only in a GitHub Actions job with `id-token: write`, in deploy.yml or restore.yml on main:
#   the Worker refuses an identity token from any other workflow, branch or repository.
#
# Without it, a data centre serves a kept page at once and learns of the release only from the
# next page it fetches from Pages, so its first view of a page after a release, or after a
# restore, was the copy from before it, days later on a quiet one. No key is held here: the job's
# GitHub identity token, minted for the hook's address, is the proof, and the Worker holds the
# only Cloudflare key. Neither token is printed or put on a command line.
set -euo pipefail

again=
if [[ ${1:-} == --again ]]; then
  again=1
  shift
fi
site=${1:-https://automancer.uk}
settle=${CLEAR_EDGE_SETTLE_SECS:-660}
hook="${site%/}/_edge/release"
# The audience the Worker checks (RELEASE_AUDIENCE): production's address, whatever site is asked.
audience=https://automancer.uk/_edge/release
: "${ACTIONS_ID_TOKEN_REQUEST_URL:?this job needs permissions: id-token: write}"
: "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?this job needs permissions: id-token: write}"

if [[ -n $again ]]; then
  first=${CLEARED_EDGE_AT:?run ops/ci/clear-edge.sh without --again first, or pass its time}
  # It can come from a workflow_dispatch input (deploy.yml clear-edge-again): a Unix time only.
  if [[ ! $first =~ ^[0-9]{10}$ ]]; then
    echo "clear-edge: CLEARED_EDGE_AT must be a Unix time in seconds" >&2
    exit 64
  fi
  wait=$((first + settle - $(date +%s)))
  ((wait > settle)) && wait=$settle
  if ((wait > 0)); then
    echo "Waiting ${wait}s for GitHub Pages' cache to turn over before clearing again"
    sleep "$wait"
  fi
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077

# Headers go to curl on stdin (-H @-), so no token is ever in a process's arguments.
printf 'Authorization: bearer %s\n' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" |
  curl -fsS --max-time 30 --retry 3 --retry-all-errors -H @- \
    --get --data-urlencode "audience=${audience}" "$ACTIONS_ID_TOKEN_REQUEST_URL" -o "$work/minted.json"
token=$(jq -r '.value // empty' "$work/minted.json")
if [[ -z $token ]]; then
  echo 'clear-edge: GitHub minted no identity token' >&2
  exit 1
fi

# Cloudflare takes a few purges a minute per account (its rate limit), so a refused or failed
# purge (502) is asked again after a pause; a refused token (401, 403) or a Worker without its
# key (503) is a fault to fix, not to wait out.
for attempt in 1 2 3 4; do
  code=$(printf 'Authorization: Bearer %s\n' "$token" |
    curl -sS --max-time 60 -X POST -H @- -o "$work/answer.json" -w '%{http_code}' "$hook" || echo 000)
  if [[ $code == 200 ]]; then
    printf 'Every data centre dropped the pages it kept from earlier releases%s: %s\n' "${again:+ (again)}" "$(tr -d '\n' <"$work/answer.json")"
    # When the second clear may run (--again), for a later step of this job.
    if [[ -z $again && -n ${GITHUB_ENV:-} ]]; then echo "CLEARED_EDGE_AT=$(date +%s)" >>"$GITHUB_ENV"; fi
    exit 0
  fi
  printf 'POST %s answered HTTP %s (attempt %s): %s\n' "$hook" "$code" "$attempt" "$(head -c 600 "$work/answer.json" 2>/dev/null | tr -d '\n')" >&2
  [[ $code == 502 || $code == 000 || $code == 429 ]] || exit 1
  sleep 20
done
exit 1
