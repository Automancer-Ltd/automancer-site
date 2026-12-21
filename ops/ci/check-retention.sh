#!/usr/bin/env bash
# Refuse a release archive GitHub will delete before the rollback promise runs out (t41521).
#
# Rollback (restore.yml), the integrity watch and the next deploy's carry-forward all fetch a
# release's signed archive from its run. A workflow asks for `retention-days: 90`, but GitHub
# silently cuts that to the repository's own artifact retention: it was 7 days until 20 Dec 2026,
# so no release older than a week could come back, and nothing said so. This reads the lifetime
# GitHub actually gave the uploaded archive and fails before anything is published when it is short.
#
# Usage: ops/ci/check-retention.sh <artifact id>   (GITHUB_REPOSITORY and GH_TOKEN set)
set -euo pipefail

repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the site repository}
artifact=${1:?name the uploaded artifact by its id}
promised=${RELEASE_RETENTION_DAYS:-90}

if [[ ! $artifact =~ ^[0-9]+$ ]]; then
  echo "check-retention: an artifact id is a number (got: $artifact)" >&2
  exit 2
fi

# GitHub dates the expiry from the start of the upload, a few seconds before created_at.
# The artifact API can answer 404 for a few seconds after the upload finishes, so wait for it.
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  if days=$(gh api "repos/$repo/actions/artifacts/$artifact" \
    --jq '((.expires_at | fromdateiso8601) - (.created_at | fromdateiso8601) + 3600) / 86400 | floor' 2>/dev/null); then
    break
  fi
  if (( attempt == 10 )); then
    echo "::error::GitHub did not list release archive $artifact after 30 s; publish nothing." >&2
    exit 1
  fi
  sleep 3
done
if (( days < promised )); then
  echo "::error::GitHub keeps this release archive $days days, not $promised: rollback could not reach it after that. Raise the repository's artifact retention (Settings > Actions > General, or: gh api -X PUT repos/$repo/actions/permissions/artifact-and-log-retention -F days=$promised), then run this workflow again." >&2
  exit 1
fi
echo "check-retention: artifact $artifact is kept $days days"
