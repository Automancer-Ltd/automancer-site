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
# Right after upload-artifact finalizes, the REST API can return HTTP 404 briefly before the
# new artifact is visible (observed twice on dbbcdc7, t42503): retry only 404s.
err=$(mktemp)
trap 'rm -f "$err"' EXIT
step=${CHECK_RETENTION_RETRY_STEP:-2}
max_attempts=6
for (( attempt = 1; attempt <= max_attempts; attempt++ )); do
  if days=$(gh api "repos/$repo/actions/artifacts/$artifact" \
    --jq '((.expires_at | fromdateiso8601) - (.created_at | fromdateiso8601) + 3600) / 86400 | floor' 2>"$err"); then
    break
  fi
  if (( attempt == max_attempts )) || ! grep -q 'HTTP 404' "$err"; then
    cat "$err" >&2
    exit 1
  fi
  delay=$(( attempt * step ))
  echo "check-retention: artifact $artifact not yet readable (HTTP 404, attempt $attempt/$max_attempts); retrying in ${delay}s" >&2
  sleep "$delay"
done
if (( days < promised )); then
  echo "::error::GitHub keeps this release archive $days days, not $promised: rollback could not reach it after that. Raise the repository's artifact retention (Settings > Actions > General, or: gh api -X PUT repos/$repo/actions/permissions/artifact-and-log-retention -F days=$promised), then run this workflow again." >&2
  exit 1
fi
echo "check-retention: artifact $artifact is kept $days days"
