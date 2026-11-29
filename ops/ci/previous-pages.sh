#!/usr/bin/env bash
# Fetch the last successful github-pages deployment and verify its archive before extracting assets.
set -euo pipefail

repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the site repository}
target=${1:?provide an empty destination directory}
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

gh run download "$run" --repo "$repo" --name github-pages --dir "$scratch"
gh attestation verify "$scratch/artifact.tar" --repo "$repo" \
  --signer-workflow "$repo/.github/workflows/deploy.yml" \
  --source-ref refs/heads/main --source-digest "$revision"

tar -xf "$scratch/artifact.tar" -C "$target" -- ./_astro ./_dictionary ./_carried.json
echo "previous-pages: verified deployment $deployment, run $run, revision $revision"
