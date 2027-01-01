# auth.botz.ai

Central SSO broker for Botz sites. This release ships the broker, dashboard, wizard, docs, CLI client library, OS keychain storage, optional site scopes, and OAuth client credentials for CI.

## What it does

- One signed session cookie for `.botz.ai` (`botz_session`, HttpOnly, Secure, SameSite=Lax).
- OIDC-style endpoints for relying sites: `/oauth/authorize`, `/oauth/token`, `/oauth/userinfo`, `/oauth/introspect`, `/oauth/revoke`, `/sso/logout`, `/jwks.json`.
- PKCE S256, `state` and `nonce` on every authorization request.
- GitHub by default. Per-tenant Microsoft Entra ID or generic OIDC when the superadmin allows it.
- Home-realm discovery by email domain or chosen org. Unknown domains and slugs fall back to GitHub without revealing whether a tenant exists.
- Superadmin provider policy, access-request queue with per-site grants (`analysis`, `mcp`, `swarm`, `studio`), encrypted client secrets, audit log.
- CLI device-code and loopback flows. Unsigned CLI login uses the same discovery as `/login`.
- Shared ESM client in `backends/auth/client` with OS keychain storage and a `0600` file fallback.
- Optional OAuth scopes `analysis`, `mcp`, `swarm`, `studio`. Scopes only narrow existing grants.
- Org-admin confidential clients for `client_credentials`. Secrets are hashed. Rotation and revocation are audited.

## CLI

```bash
botz login                  # browser + loopback, discovery if not signed in
botz login --org acme       # org slug hint for tenant routing
botz login --no-browser     # device code
botz whoami
botz auth token
botz logout
```

Token storage prefers the OS keychain (`service: botz-auth`): macOS Keychain, Linux Secret Service (`secret-tool`), Windows Credential Manager. Fallback is `~/.config/botz/auth.json` mode `0600`. Force the file store with `BOTZ_AUTH_TOKEN_STORE=file`.

## CI and client credentials

Existing pipelines keep `BOTZ_API_KEY` or `SWARM_TOKEN`. Those bearer keys continue to work on the site APIs.

For short-lived OAuth tokens:

1. An org admin opens **Service clients** on auth.botz.ai and creates a confidential client with the sites the pipeline needs.
2. Copy the client id and the one-time secret into the CI secret store.
3. Exchange them:

```bash
curl -s -X POST "$BOTZ_AUTH_ORIGIN/oauth/token" \
  -d grant_type=client_credentials \
  -d client_id="$BOTZ_CLIENT_ID" \
  -d client_secret="$BOTZ_CLIENT_SECRET" \
  -d "scope=analysis"
```

The token is bound to that organisation and the client's site grants. A `scope` value can only narrow those grants. Rotate or revoke the client from the same page.

The unified CLI also accepts:

```yaml
BOTZ_CLIENT_CREDENTIALS: "1"
BOTZ_CLIENT_ID: ${{ secrets.BOTZ_CLIENT_ID }}
BOTZ_CLIENT_SECRET: ${{ secrets.BOTZ_CLIENT_SECRET }}
```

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
