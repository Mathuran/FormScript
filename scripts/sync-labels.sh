#!/usr/bin/env bash
# Creates or updates the board labels from .github/labels.json.
# Usage: scripts/sync-labels.sh [owner/repo]   (needs gh and jq)
set -euo pipefail
repo="${1:-Mathuran/FormScript}"
root="$(cd "$(dirname "$0")/.." && pwd)"
jq -c '.[]' "$root/.github/labels.json" | while read -r label; do
  name="$(jq -r .name <<<"$label")"
  color="$(jq -r .color <<<"$label")"
  desc="$(jq -r .description <<<"$label")"
  encoded="$(jq -rn --arg n "$name" '$n|@uri')"
  if gh api "repos/$repo/labels/$encoded" >/dev/null 2>&1; then
    gh api -X PATCH "repos/$repo/labels/$encoded" -f color="$color" -f description="$desc" >/dev/null
    echo "updated  $name"
  else
    gh api "repos/$repo/labels" -f name="$name" -f color="$color" -f description="$desc" >/dev/null
    echo "created  $name"
  fi
done
