# auth.botz.ai

Central SSO broker for Botz sites. This first release ships the broker, dashboard, wizard, docs and CLI client library. analysis, mcp, swarm and studio keep their current sign-in until follow-up integration PRs.

## What it does

- One signed session cookie for `.botz.ai` (`botz_session`, HttpOnly, Secure, SameSite=Lax).
- OIDC-style endpoints for relying sites: `/oauth/authorize`, `/oauth/token`, `/oauth/userinfo`, `/oauth/introspect`, `/oauth/revoke`, `/sso/logout`, `/jwks.json`.
- PKCE S256, `state` and `nonce` on every authorization request.
- GitHub by default. Per-tenant Microsoft Entra ID or generic OIDC when the superadmin allows it.
- Home-realm discovery by email domain or chosen org.
- Superadmin provider policy, access-request queue with per-site grants (`analysis`, `mcp`, `swarm`, `studio`), encrypted client secrets, audit log.
- CLI device-code and loopback flows. Shared ESM client in `backends/auth/client`.

## Environment

Copy `backends/auth/.env.example` to `backends/auth/.env` on the droplet (`chmod 600`). Required:

| Variable | Purpose |
| --- | --- |
| `AUTH_SESSION_SECRET` | Seals session, OAuth state and tenant cookies |
| `AUTH_SECRETS_KEY` | 32-byte hex key for client-secret encryption at rest |
| `AUTH_GITHUB_CLIENT_ID` / `AUTH_GITHUB_CLIENT_SECRET` | Platform GitHub OAuth App |
| `AUTH_PUBLIC_ORIGIN` | `https://auth.botz.ai` |
| `AUTH_COOKIE_DOMAIN` | `.botz.ai` |
| `AUTH_SUPERADMIN_LOGINS` | Comma-separated GitHub logins (default `wyvern8`) |

Optional: `AUTH_JWT_PRIVATE_KEY`, `AUTH_GITHUB_ALLOWED_ORG`, `AUTH_DATA_DIR`, `AUTH_PORT`. Never set `AUTH_DEMO=1` in production. The process refuses to start if `AUTH_DEMO=1` and `AUTH_PUBLIC_ORIGIN` is `https://auth.botz.ai`.

GitHub OAuth App callback: `https://auth.botz.ai/sso/github/callback`.
Entra / OIDC redirect URI: `https://auth.botz.ai/sso/oidc/callback`.

## DNS and Cloudflare

`*.botz.ai` is already a Cloudflare-proxied wildcard to the droplet. No extra DNS record is required for `auth.botz.ai`. Keep the hostname proxied (orange cloud) and do not cache HTML or `/oauth/*` (the vhost sends `Cache-Control: private, no-store`).

Create `backends/auth/data` owned by uid 1000 before the first `compose up`:

```bash
sudo install -d -o 1000 -g 1000 -m 0750 backends/auth/data
```

## Local demo (screenshots)

```bash
AUTH_DEMO=1 AUTH_COOKIE_SECURE=0 AUTH_PUBLIC_ORIGIN=http://127.0.0.1:8790 \
  AUTH_DATA_DIR=/tmp/auth-botz-demo node backends/auth/index.mjs
```

Then open `http://127.0.0.1:8790/login`. Demo users: `wyvern8` (superadmin) and `alex-admin` (acme-partner org admin).

## Proposed integration order

1. analysis.botz.ai (browser + `model-analysis` CLI)
2. mcp.botz.ai
3. swarm.botz.ai (`botz-mcp-swarm-cli`)
4. studio.botz.ai (shared sign-in only; keep the current board layout)
5. `botz-cli`
