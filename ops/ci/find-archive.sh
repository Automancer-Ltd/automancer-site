#!/usr/bin/env bash
# Name the ci.yml run whose Pages archive a merge publishes (t41081), or fail.
#
# ci.yml uploads the site it built and audited as `pages-<tree>`, named by the git tree of the
# commit it built; a merge publishes the archive named for the merged tree. The newest archive of
# that name whose run is a green ci.yml run of a pull request (or of a dispatch) is used, and only
# when that run built the head commit of the pull request being merged, held in this repository
# (t42212, t43895).
#
# A pull request from a fork runs the fork's own copy of ci.yml here, in this repository: once
# someone approves its run, or at once for anyone who has contributed before (the repository asks
# approval only of first-time contributors). Its archives are listed beside ours, under any name it
# chooses, and its run is a green ci.yml pull_request run like ours. Until t42212 such a run could
# upload a site of its own as `pages-<tree>` for the tree of a pull request about to merge (the tree
# is public), and the merge would have signed it as main's release and published it on
# automancer.uk. A run's head repository is where the commit it built lives: pushing a branch to this
# repository needs write access, so a run whose head repository is any other is passed over.
#
# This repository's own pull requests need the same care: Dependabot's run new package versions in
# CI before anyone has merged them, and a hostile package there could upload its own site under the
# name of another pull request's tree. So the run must also have built <head>, the commit merged,
# or <merged>, the commit on main: `gh workflow run ci.yml --ref main` builds that one when a merge
# left no archive, and only merged code runs there.
#
# Usage: ops/ci/find-archive.sh <tree> <head> <merged>   (GITHUB_REPOSITORY and GH_TOKEN set)
# Prints the run id on stdout; says why each other run was passed over on stderr.
set -euo pipefail

repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must name the site repository}
tree=${1:?name the merged commit tree}
head=${2:?name the head commit of the merged pull request}
merged=${3:?name the merged commit on main}
for id in "$tree" "$head" "$merged"; do
  if [[ ! $id =~ ^[0-9a-f]{40}$ ]]; then
    echo "find-archive: a tree or commit is 40 hex digits (got: $id)" >&2
    exit 2
  fi
done
name="pages-$tree"

runs=$(gh api "repos/$repo/actions/artifacts?name=$name&per_page=30" \
  | jq -r '.artifacts | sort_by(.created_at) | reverse | .[] | select(.expired | not)
           | select(.workflow_run != null) | .workflow_run.id')
for run in $runs; do
  IFS=$'\t' read -r path event conclusion home built built_in < <(gh api "repos/$repo/actions/runs/$run" \
    | jq -r '[.path // "-", .event // "-", .conclusion // "-",
              (if .head_repository.id != null and .head_repository.id == .repository.id
                 and .repository.full_name == $repo then "own" else "other" end),
              .head_sha // "-",
              .head_repository.full_name // "a deleted repository"] | @tsv' --arg repo "$repo")
  if [[ $home != own ]]; then
    echo "find-archive: run $run was built from $built_in, not $repo: skipped" >&2
  elif [[ $built != "$head" && $built != "$merged" ]]; then
    echo "find-archive: run $run built $built, not the merged head $head or $merged on main: skipped" >&2
  elif [[ $path != .github/workflows/ci.yml ]]; then
    echo "find-archive: run $run is $path, not ci.yml: skipped" >&2
  elif [[ ! $event =~ ^(pull_request|workflow_dispatch)$ ]]; then
    echo "find-archive: run $run was started by $event: skipped" >&2
  elif [[ $conclusion != success ]]; then
    echo "find-archive: run $run concluded $conclusion: skipped" >&2
  else
    echo "find-archive: tree $tree was built and audited by ci.yml run $run" >&2
    echo "$run"
    exit 0
  fi
done
echo "::error::No green build of $head with tree $tree is available as $name. Update the pull request to the current main, let CI run, then merge it again." >&2
exit 1
