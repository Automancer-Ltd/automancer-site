#!/usr/bin/env bash
# Plan first. The target is mandatory. A bare invocation cannot touch production.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $# != 2 || ! $1 =~ ^(bootstrap|probe|closed|production)$ || ! $2 =~ ^(plan|apply)$ ]]; then
  echo 'usage: ops/edge/deploy.sh bootstrap|probe|closed|production plan|apply' >&2
  exit 64
fi
if [[ -n $(git status --porcelain) ]]; then
  echo 'Deploy only from a clean, committed checkout.' >&2
  exit 1
fi
node ops/edge/build.mjs --check
# Alchemy's CI mode restricts cloud provider credentials to this environment.
exec bwrun CLOUDFLARE_API_TOKEN=AUT_SITE_CLOUDFLARE_EDGE_DEPLOY_TOKEN -- \
  env CI=true CLOUDFLARE_ACCOUNT_ID=d974bcbc49ae64c2675c1ff7f410ba94 SITE_EDGE_TARGET="$1" \
  node ops/edge/apply.ts "$2"
