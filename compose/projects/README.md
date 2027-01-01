# Optional Compose services for `*.botz.ai` proxy projects

Proxy-type subdomain projects (`projects/botz.ai/<name>/project.yml`) reverse-proxy to a container on the **default Compose network**. Do **not** publish host ports for these services.

## Pattern

1. Scaffold the project:

   ```bash
   ./scripts/new-botz-project.sh myapp --proxy myapp:8080
   ```

2. Add a compose fragment for the service (this directory):

   ```yaml
   # compose/projects/myapp.yml
   services:
     myapp:
       image: your-image:tag
       restart: unless-stopped
       # No `ports:` — reachable only as http://myapp:8080 from nginx
       expose:
         - "8080"
   ```

3. **Deploy:** `scripts/deploy-safe.sh` and `./scripts/deploy.sh` automatically merge every `compose/projects/*.yml` fragment with `docker-compose.yml` (compose project name stays `zoto-sites`). When there are no fragments, behaviour matches a plain `docker compose up`.

   Manual equivalent:

   ```bash
   docker compose -p zoto-sites -f docker-compose.yml -f compose/projects/myapp.yml up -d --build
   ```

## Persistent data

If a project service bind-mounts host paths, add each path to `deploy/persistent-data.txt` under **DATA** or **ALLOWED_COMPOSE_BIND_SOURCES** so `scripts/check-persistent-mounts.js` and `scripts/deploy-safe.sh` stay green.

The botz editorial archive at `backends/botz.ai/cache` is guarded separately — never remove or weaken that entry.

## today.zoto.io

`compose/projects/today.yml` runs the today API on port 3001 (internal). Copy `backends/today.zoto.io/.env.example` to `.env` if you need optional webcam/traffic keys; **news uses Hacker News (Algolia) and needs no API key.**

## Internal networking

- Service name in `proxy.upstream` must match the Compose service name (e.g. `http://myapp:8080`).
- `nginx` depends on `botz` today; add `depends_on` for your service if nginx must wait for it on startup.

## mcp.botz.ai

`compose/projects/botz-mcp.yml` runs [zotoio/botz-mcp](https://github.com/zotoio/botz-mcp) from a gitignored checkout at `backends/botz-mcp` (image built with `BOTZ_EXTRAS=cursor`). Secrets live in `backends/mcp/.env` (see `backends/mcp/.env.example`); state in `backends/mcp/data`. The vhost (`projects/botz.ai/mcp/project.yml`) uses `proxy.streaming: true`: unbuffered streamable HTTP, 900s timeouts, `X-Forwarded-Proto https`, and `cache: no-store`. Full env reference: botz-mcp `docs/deploy/mcp.botz.ai.md`.

## d20.zoto.io

`compose/projects/d20-games.yml` runs the multi-game showcase and subdomain host from a gitignored checkout at `backends/d20-games` (`d20.zoto.io` and `*.d20.zoto.io`). The hardened non-root read-only container listens internally on `http://d20-games:4320` (zero host ports, zero persistent bind mounts, zero secrets). `sites/d20.zoto.io.json` generates a full-site reverse proxy with dynamic Docker DNS, WebSocket upgrade support (for multiplayer `/api/ws` hubs), and `proxy_buffering off` for HTTP `206 Partial Content` video range streaming.

**Nested-subdomain TLS caveat:** Cloudflare free Universal SSL covers `d20.zoto.io` but not second-level `*.d20.zoto.io` hostnames. These hosts are DNS-only, so the vhost serves the Let's Encrypt DNS-01 wildcard at host `ssl/d20/fullchain.pem` and `ssl/d20/privkey.pem` (container paths `/etc/nginx/certs/d20/`). Deploy fails if `d20.zoto.io`, `facetfall.d20.zoto.io`, or `highland-fury.d20.zoto.io` serves `CN=localhost` or a certificate that does not cover that hostname.

## auth.botz.ai

`compose/projects/auth.yml` builds the in-repo Node service at `backends/auth`. Secrets live in `backends/auth/.env` (see `backends/auth/.env.example`); persisted state in `backends/auth/data`. The vhost (`projects/botz.ai/auth/project.yml`) uses `cache: no-store`. Health: `GET /health`. Pipeline deploy (`scripts/deploy-sites.sh`) syncs runtime files into the running `auth` container (no image rebuild). Relying sites keep their current sign-in until follow-up integration PRs.

## analysis.botz.ai

`compose/projects/analysis.yml` runs [zotoio/model-analysis-tools](https://github.com/zotoio/model-analysis-tools) from a gitignored checkout at `backends/model-analysis-tools` (root `Dockerfile`; start command `node site/server.mjs`). Secrets live in `backends/analysis/.env` (see `backends/analysis/.env.example`); persisted state in `backends/analysis/data` (`ANALYSIS_DATA_DIR=/data` in the container). The vhost (`projects/botz.ai/analysis/project.yml`) uses `proxy.streaming: true` for Streamable HTTP MCP at `/mcp` (same nginx pattern as mcp.botz.ai). Health: `GET /health` and `GET /api/health`. Without `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` the process still serves public pages; GitHub sign-in returns 503 until OAuth is configured. Pipeline deploy (`scripts/deploy-sites.sh`) tracks `ANALYSIS_REPO` (default `git@github.com:zotoio/model-analysis-tools.git`) and copies changed `/app` files into the running `analysis` container when `main` moves ahead of `COMMIT_SHA` (no image rebuild).

## studio.botz.ai

`compose/projects/studio.yml` runs [zotoio/grok-agent-studio](https://github.com/zotoio/grok-agent-studio) from a gitignored checkout at `backends/grok-agent-studio` (`STUDIO_HOSTING=public`). Visitors get the simulated site. GitHub sign-in uses the botzai-studio GitHub App; members of the `botzai-studio/studio-users` team get live runs on `grok-4.7` under the daily cap, and access requests and guard alerts go to the alert webhook. Secrets live in `backends/studio/.env` (chmod 600; `CURSOR_API_KEY`, `TYPESAFE_API_KEY`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_WEBHOOK_SECRET`, `STUDIO_SESSION_SECRET`, `STUDIO_ALERT_WEBHOOK_URL`, `STUDIO_ALERT_WEBHOOK_TOKEN`). The App private key is `/etc/botz/secrets/studio/github-app.pem` (dir 0500, file 0400, owner 1000:1000), mounted read-only at `/run/secrets/studio`. Signed-in members and admins get live GitHub through the App installation token (`GITHUB_MODE=live`); visitors get the simulated board. The container runs as uid 1000 with a read-only root filesystem, tmpfs `/tmp`, `/app/.next/cache` and `/home/node` (the Cursor SDK agent store lives in `~/.cursor`), all capabilities dropped and `no-new-privileges`. State lives in `backends/studio/data` (create it owned by 1000:1000 before the first `up`), the only writable path. Health: `GET /api/health`. Every Deploy workflow run (`scripts/deploy-sites.sh`) builds studio along with botz, nginx, today and discord, then recreates them; a failed build fails the deploy before any container is replaced, and `/api/health` is checked afterwards with automatic rollback. Before building, the checkout is refreshed to the latest `zotoio/grok-agent-studio` main when a newer commit is available: either staged as `backends/grok-agent-studio.next` (a `git archive` extract with `COMMIT_SHA`), or fetched by the droplet from `STUDIO_REPO` when the checkout owner has read access to the private repo. Without either, the current checkout (its commit is in `backends/grok-agent-studio/COMMIT_SHA`) is rebuilt as is. The replaced tree is kept as `backends/grok-agent-studio.prev-<ts>`.
