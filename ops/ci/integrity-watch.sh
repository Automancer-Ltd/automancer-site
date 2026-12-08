#!/usr/bin/env bash
# Between releases, check that production still serves the last signed Pages release (t33056).
#
# The deploy compares every live body with the signed archive once, as it publishes. Nothing
# compared them again until the next release, a day later on average. This runs on a schedule
# (.github/workflows/integrity.yml) and fails when, outside a release:
#   - a body production serves differs from the signed archive of the live deployment, read as a
#     visitor reads it (the data centre's kept copy), on every one of three reads; or
#   - the live edge Worker (X-Edge-Source) is neither ops/edge/worker.js at that release (or, after
#     a restore, at the main commit that restored it: restore.yml publishes an earlier release
#     behind the Worker already live, t33465) nor at the head of an open pull request from a branch
#     of this repository (AGENTS.md: deploy a Worker change from its branch before merging it).
# It never writes anywhere and holds no secret. While a deploy or a restore runs, or when one starts
# before it finishes, it says so and passes: each checks the bytes it publishes itself.
#
# Usage: ops/ci/integrity-watch.sh [origin]   (GITHUB_REPOSITORY and GH_TOKEN set; full clone)
set -euo pipefail

repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the site repository}
site=${1:-https://automancer.uk}
here=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# A deploy or restore queued or running, by its workflow runs; and the live deployment, by
# GitHub's record.
releases_running() {
  local workflow count total=0
  for workflow in deploy.yml restore.yml; do
    count=$(gh run list --repo "$repo" --workflow "$workflow" --limit 20 --json status \
      --jq '[.[] | select(.status != "completed")] | length') || return 1
    [[ $count =~ ^[0-9]+$ ]] || return 1
    total=$((total + count))
  done
  echo "$total"
}
live_deployment() {
  gh api "repos/$repo/deployments?environment=github-pages&per_page=1" --jq '.[0].id'
}
in_flight() {
  printf '::notice::%s, so this check stands down: the deploy compares every live body with its own signed archive.\n' "$1"
  exit 0
}

running=$(releases_running) || running=
[[ $running =~ ^[0-9]+$ ]] || { echo "integrity: cannot read deploy runs (got: $running)" >&2; exit 1; }
(( running == 0 )) || in_flight 'A release is being deployed'
before=$(live_deployment)

mkdir "$work/archive"
ops/ci/previous-pages.sh "$work/archive" --whole | tee "$work/found"
revision=$(sed -n 's/^previous-pages: verified deployment .* revision \([0-9a-f]\{40\}\)$/\1/p' "$work/found")
[[ $revision =~ ^[0-9a-f]{40}$ ]] || { echo 'integrity: no revision named by previous-pages.sh' >&2; exit 1; }
# A restore publishes that release behind the Worker live when it ran: main's at that commit.
restored_at=$(sed -n 's/^previous-pages: run [0-9]* restored revision [0-9a-f]\{40\} from main at \([0-9a-f]\{40\}\)$/\1/p' "$work/found")
# The release's own ops/ (its Worker and checker), from the full clone.
mkdir "$work/release"
git -C "$here" archive "$revision" ops | tar -x -C "$work/release"

failed=0

# The live Worker: this release's, or a reviewed branch's deployed ahead of its merge.
sha_of() { printf 'sha256:%s' "$(sha256sum | cut -d' ' -f1)"; }
served=$(curl -sS --max-time 20 --retry 3 --retry-all-errors -o /dev/null -D - "$site/" | tr -d '\r' \
  | sed -n 's/^[Xx]-[Ee]dge-[Ss]ource:[[:space:]]*//p' | head -1) || true
released=$(sha_of < "$work/release/ops/edge/worker.js")
worker_from=
if [[ $served == "$released" ]]; then
  worker_from="release $revision"
elif [[ -n $restored_at && $served == "$(git -C "$here" show "$restored_at:ops/edge/worker.js" | sha_of)" ]]; then
  worker_from="main at $restored_at, which restored release $revision"
else
  while IFS=$'\t' read -r number head; do
    [[ $number =~ ^[0-9]+$ && $head =~ ^[0-9a-f]{40}$ ]] || continue
    branch=$(gh api "repos/$repo/contents/ops/edge/worker.js?ref=$head" -H 'Accept: application/vnd.github.raw' | sha_of) || continue
    if [[ $served == "$branch" ]]; then
      worker_from="pull request #$number ($head)"
      break
    fi
  done < <(gh pr list --repo "$repo" --state open --limit 100 --json number,headRefOid,isCrossRepository \
    --jq '.[] | select(.isCrossRepository | not) | [.number, .headRefOid] | @tsv')
fi
if [[ -z $worker_from ]]; then
  printf 'integrity: FAIL the live edge Worker is %s; ops/edge/worker.js at the live release %s is %s, and no open pull request from this repository ships it (docs/DEPLOYMENT.md, Which Worker is live)\n' \
    "${served:-not named}" "$revision" "$released" >&2
  failed=1
else
  echo "integrity: the live edge Worker is ops/edge/worker.js at $worker_from"
fi

# Every body, as a visitor reads it, with the release's own checker (this one for a release
# older than the watch).
checker="$work/release/ops/verify-release-bytes.mjs"
grep -q -- '--as-visitor' "$checker" || checker="$here/ops/verify-release-bytes.mjs"
bytes=0
node "$checker" --as-visitor --attempts=3 "$work/archive" "$site/" || bytes=$?

# A release that started or finished meanwhile changed what was served under the reads.
running=$(releases_running) || running=
if [[ $running != 0 || $(live_deployment) != "$before" ]]; then
  in_flight 'A release started while this check read production'
fi
if (( bytes != 0 )); then
  if [[ $worker_from == pull* ]]; then
    printf '::warning::Live bodies differ from release %s while the Worker from %s is live ahead of its merge. Its release rechecks them.\n' "$revision" "$worker_from"
  else
    failed=1
  fi
fi
(( failed == 0 )) || { echo "integrity: production differs from the signed release $revision" >&2; exit 1; }
echo "integrity: production serves the signed release $revision"
