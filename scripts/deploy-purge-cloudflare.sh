#!/usr/bin/env bash
# Purge Cloudflare edge cache after a deploy that changed static or nginx content.
# Reads CF_ZONE_ID and CF_API_TOKEN from backends/botz.ai/.env on the droplet.
# Never fails the deploy when credentials are absent.
set -euo pipefail
ROOT="${DEPLOY_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
ENV_FILE="$ROOT/backends/botz.ai/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "deploy: cloudflare purge skipped (no $ENV_FILE)"
  exit 0
fi
# shellcheck disable=SC1090
set -a
source "$ENV_FILE"
set +a
if [[ -z "${CF_ZONE_ID:-}" || -z "${CF_API_TOKEN:-}" ]]; then
  echo "deploy: cloudflare purge skipped (CF_ZONE_ID or CF_API_TOKEN not set)"
  exit 0
fi
PURGE_URLS="${1:-}"
if [[ -z "$PURGE_URLS" ]]; then
  PURGE_URLS="https://botz.ai/ https://botz.ai/index.html"
fi
payload=$(python3 - "$PURGE_URLS" <<'PY'
import json, sys
urls = sys.argv[1].split()
print(json.dumps({"files": urls}))
PY
)
code=$(curl -sS -o /tmp/cf-purge.json -w "%{http_code}" \
  -X POST "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/purge_cache" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  -H "Content-Type: application/json" \
  --data "$payload")
if [[ "$code" != "200" ]]; then
  echo "deploy: WARNING cloudflare purge failed http=$code" >&2
  cat /tmp/cf-purge.json >&2 || true
  exit 0
fi
echo "deploy: cloudflare purge ok"