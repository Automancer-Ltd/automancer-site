#!/usr/bin/env bash
# Fetch an earlier release's signed Pages archive, unchanged, and prove it can be published again
# (t33465; .github/workflows/restore.yml). Nothing is built or installed: the archive is the one
# deploy.yml built, audited, signed and published for that commit, and it must still verify
# against that signature before anything else reads it.
#
# Usage: ops/ci/restore-release.sh <full main commit> <empty directory>
#   (GITHUB_REPOSITORY and GH_TOKEN set). Leaves <directory>/artifact.tar and <directory>/site/.
set -euo pipefail

repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the site repository}
revision=${1:?name the release by its full 40-character commit on main}
target=${2:?provide an empty destination directory}
here=$(cd "$(dirname "$0")/../.." && pwd)

if [[ ! $revision =~ ^[0-9a-f]{40}$ ]]; then
  echo "restore: name the release by its full 40-character commit on main (got: $revision)" >&2
  exit 2
fi

# The deploy run that published this signed archive. The verification or journey may have
# failed after publication. The deploy job's result records whether Pages accepted the archive.
run=
while read -r candidate; do
  [[ $candidate =~ ^[0-9]+$ ]] || continue
  published=$(gh run view "$candidate" --repo "$repo" --json jobs \
    --jq '[.jobs[] | select(.name == "deploy" and .conclusion == "success")] | length')
  if [[ $published == 1 ]]; then
    run=$candidate
    break
  fi
done < <(gh run list --repo "$repo" --workflow deploy.yml --branch main --commit "$revision" \
  --limit 10 --json databaseId --jq '.[].databaseId')
if [[ -z $run ]]; then
  echo "restore: no deploy run on main published $revision (gh run list --workflow deploy.yml --commit $revision)" >&2
  exit 1
fi

mkdir -p "$target"
if ! gh run download "$run" --repo "$repo" --name github-pages --dir "$target"; then
  echo "restore: deploy run $run kept no github-pages archive; releases are kept 90 days (the repository's artifact retention, ops/ci/check-retention.sh)" >&2
  exit 1
fi
gh attestation verify "$target/artifact.tar" --repo "$repo" \
  --signer-workflow "$repo/.github/workflows/deploy.yml" \
  --source-ref refs/heads/main --source-digest "$revision"

mkdir "$target/site"
tar -xf "$target/artifact.tar" -C "$target/site"
node "$here/ops/ci/restorable.mjs" "$target/site"
echo "restore: verified the signed release of $revision from deploy run $run"
