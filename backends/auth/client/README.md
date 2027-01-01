# Botz shared CLI auth client

ESM library with no runtime dependencies. Follow-up PRs will wire this into `model-analysis`, `botz-mcp-swarm-cli`, and `botz-cli`.

## Commands the CLIs should expose

- `login` — browser loopback (`127.0.0.1` random port, PKCE S256)
- `login --no-browser` — device code
- `whoami`
- `org use <org>`
- `project use <project>`
- `logout` — revokes the refresh token and deletes the local file

## Token storage

Prefer the OS keychain (`service: botz-auth`). Fallback: `~/.config/botz/auth.json` mode `0600`. Access tokens expire in one hour. CI keeps `BOTZ_API_KEY` / `SWARM_TOKEN`.
