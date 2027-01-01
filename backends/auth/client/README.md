# Botz shared CLI auth client

ESM library with no runtime dependencies. The unified `botz` CLI and follow-up site CLIs use this library to sign in through auth.botz.ai.

## Commands the CLIs should expose

- `login` — browser loopback (`127.0.0.1` random port, PKCE S256). Optional `--org` or email starts tenant discovery.
- `login --no-browser` — device code. The same org or email hint is sent to `/cli/device`.
- `whoami`
- `org use <org>`
- `project use <project>`
- `logout` — revokes the refresh token and deletes the local tokens
- `auth token` — print a bearer token for scripts (never pass tokens as argv)

## Token storage

Prefer the OS keychain (`service: botz-auth`, account `default`):

- macOS: `security` generic password
- Linux: `secret-tool` (Secret Service)
- Windows: Credential Manager via the PasswordVault API

If the keychain is unavailable, or `BOTZ_AUTH_TOKEN_STORE=file` / `AUTH_TOKEN_STORE=file`, tokens are written to `~/.config/botz/auth.json` with mode `0600`. Access tokens expire in one hour.

## CI

Keep `BOTZ_API_KEY` or `SWARM_TOKEN` for existing pipelines. OAuth client credentials use `BOTZ_CLIENT_ID` and `BOTZ_CLIENT_SECRET` against `/oauth/token` with `grant_type=client_credentials`.
