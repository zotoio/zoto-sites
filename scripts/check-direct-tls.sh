#!/usr/bin/env bash
# Fail when a directly reached (non-Cloudflare) vhost serves the generated CN=localhost certificate.
# Usage: scripts/check-direct-tls.sh [host:port]
set -euo pipefail

CONNECT="${1:-127.0.0.1:443}"
HOSTS=(d20.zoto.io facetfall.d20.zoto.io highland-fury.d20.zoto.io)

command -v openssl >/dev/null || { echo "check-direct-tls: openssl is required" >&2; exit 1; }

for host in "${HOSTS[@]}"; do
  pem="$(echo | openssl s_client -connect "$CONNECT" -servername "$host" 2>/dev/null | openssl x509 2>/dev/null || true)"
  if [ -z "$pem" ]; then
    echo "check-direct-tls: no certificate from ${CONNECT} for ${host}" >&2
    exit 1
  fi
  subject="$(printf '%s\n' "$pem" | openssl x509 -noout -subject)"
  if printf '%s\n' "$subject" | grep -Eq 'CN[[:space:]]*=[[:space:]]*localhost'; then
    echo "check-direct-tls: ${host} serves ${subject}" >&2
    exit 1
  fi
  # openssl -checkhost exits 0 even when the name does not match; read the result line.
  match="$(printf '%s\n' "$pem" | openssl x509 -noout -checkhost "$host")"
  if ! printf '%s\n' "$match" | grep -Fq 'does match certificate'; then
    echo "check-direct-tls: ${host} certificate does not cover that name (${subject}; ${match})" >&2
    exit 1
  fi
  echo "check-direct-tls: ${host} ${subject}"
done
