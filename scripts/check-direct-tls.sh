#!/usr/bin/env bash
# Fail when a directly reached (non-Cloudflare) vhost serves the generated CN=localhost certificate.
# Usage: scripts/check-direct-tls.sh [host:port]
set -euo pipefail

CONNECT="${1:-127.0.0.1:443}"
HOSTS=(d20.zoto.io facetfall.d20.zoto.io)

command -v openssl >/dev/null || { echo "check-direct-tls: openssl is required" >&2; exit 1; }

for host in "${HOSTS[@]}"; do
  pem="$(echo | openssl s_client -connect "$CONNECT" -servername "$host" 2>/dev/null | openssl x509 2>/dev/null || true)"
  if [ -z "$pem" ]; then
    echo "check-direct-tls: no certificate from ${CONNECT} for ${host}" >&2
    exit 1
  fi
  subject="$(printf '%s\n' "$pem" | openssl x509 -noout -subject)"
  san="$(printf '%s\n' "$pem" | openssl x509 -noout -ext subjectAltName 2>/dev/null || true)"
  if printf '%s\n' "$subject" | grep -Eq 'CN[[:space:]]*=[[:space:]]*localhost'; then
    echo "check-direct-tls: ${host} serves ${subject}" >&2
    exit 1
  fi
  if ! printf '%s\n%s\n' "$subject" "$san" | grep -Fq 'd20.zoto.io'; then
    echo "check-direct-tls: ${host} certificate does not cover d20.zoto.io (${subject})" >&2
    exit 1
  fi
  echo "check-direct-tls: ${host} ${subject}"
done
