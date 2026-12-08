#!/usr/bin/env bash
# Fetch the last successful github-pages deployment and verify its archive before extracting assets.
# With --whole, extract the whole archive (the integrity watch, ops/ci/integrity-watch.sh).
set -euo pipefail

repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the site repository}
target=${1:?provide an empty destination directory}
whole=${2:-}
[[ -z $whole || $whole == --whole ]] || { echo "previous-pages: unknown option $whole" >&2; exit 2; }
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

deployments=$(gh api "repos/$repo/deployments?environment=github-pages&per_page=10" \
  --jq '.[] | select(.ref == "main" or .ref == "refs/heads/main") | [.id, .sha] | @tsv')
prefix="https://github.com/$repo/actions/runs/"
run=
while IFS=$'\t' read -r deployment revision; do
  [[ $deployment =~ ^[0-9]+$ && $revision =~ ^[0-9a-f]{40}$ ]] || continue
  url=$(gh api "repos/$repo/deployments/$deployment/statuses?per_page=1" \
    --jq '.[] | select(.state == "success") | .log_url')
  [[ $url == "$prefix"* ]] || continue
  link=${url#"$prefix"}
  if [[ $link =~ ^([0-9]+)/job/[0-9]+$ ]]; then
    run=${BASH_REMATCH[1]}
    break
  fi
done <<< "$deployments"

if [[ -z $run ]]; then
  echo 'previous-pages: no successful GitHub Pages deployment found' >&2
  exit 1
fi

# A restore (.github/workflows/restore.yml, t33465) publishes an earlier release's signed archive
# unchanged, from the main commit it was dispatched on. Its run is titled with the release it
# restored, and that archive must still verify as deploy.yml's own release of that commit.
read -r workflow event branch title < <(gh api "repos/$repo/actions/runs/$run" \
  --jq '[.path, .event, .head_branch, .display_title] | join(" ")')
if [[ $workflow == .github/workflows/restore.yml ]]; then
  restored=${title##* }
  if [[ $event != workflow_dispatch || $branch != main || ! $restored =~ ^[0-9a-f]{40}$ ]]; then
    echo "previous-pages: restore run $run names no release it restored (got: $event on $branch, \"$title\")" >&2
    exit 1
  fi
  echo "previous-pages: run $run restored revision $restored from main at $revision"
  revision=$restored
fi

gh run download "$run" --repo "$repo" --name github-pages --dir "$scratch"
gh attestation verify "$scratch/artifact.tar" --repo "$repo" \
  --signer-workflow "$repo/.github/workflows/deploy.yml" \
  --source-ref refs/heads/main --source-digest "$revision"

if [[ -n $whole ]]; then
  tar -xf "$scratch/artifact.tar" -C "$target"
else
  tar -xf "$scratch/artifact.tar" -C "$target" -- ./_astro ./_dictionary ./_carried.json
fi
echo "previous-pages: verified deployment $deployment, run $run, revision $revision"
