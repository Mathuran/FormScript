#!/usr/bin/env bash
# Creates whatever the hosted beta is missing, then deploys it. Run by
# .github/workflows/deploy-beta.yml, and safe to run again after a failure.
# Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and BETA_URL.
set -euo pipefail

database=formscript-beta
bucket=formscript-beta-exports

pnpm wrangler d1 info "$database" > /dev/null 2>&1 || pnpm wrangler d1 create "$database"
pnpm wrangler r2 bucket info "$bucket" > /dev/null 2>&1 || pnpm wrangler r2 bucket create "$bucket"
rules=$(pnpm wrangler r2 bucket lifecycle list "$bucket")
if ! grep -q old-compiles <<< "$rules"; then
  pnpm wrangler r2 bucket lifecycle add "$bucket" old-compiles compiled/ --expire-days 30 --force
fi

# The first deploy must bring its secrets. Later ones keep them: a new auth secret would sign
# everyone out and disconnect their agents, so an unclear answer stops here.
status=$(curl -sS -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/formscript-beta/settings")
case "$status" in
  200)
    pnpm deploy:beta
    ;;
  404)
    secrets=$(mktemp)
    trap 'rm -f "$secrets"' EXIT
    # AI generation stays off until the owner sets a real key with `wrangler secret put`.
    printf '%s\n' \
      "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" \
      "BETTER_AUTH_URL=$BETA_URL" \
      "OPENROUTER_API_KEY=not-configured" \
      "SUPPORT_EMAIL=support@example.com" > "$secrets"
    pnpm deploy:beta --secrets-file "$secrets"
    ;;
  *)
    echo "Cloudflare answered $status when asked whether the beta exists." >&2
    exit 1
    ;;
esac

expect() {
  local want=$1 got
  shift
  got=$(curl -sS --retry 5 --retry-delay 5 --retry-all-errors -o /dev/null -w '%{http_code}' "$@")
  echo "$got (expected $want): ${*: -1}"
  [ "$got" = "$want" ]
}
sleep 10
expect 200 "$BETA_URL/"
expect 200 "$BETA_URL/.well-known/oauth-protected-resource/mcp"
expect 401 -X POST -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "$BETA_URL/mcp"
