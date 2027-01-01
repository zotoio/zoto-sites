# AGENTS.md

## Cursor Cloud specific instructions

### Product focus

Primary development target is **botz.ai** (GenAI news): Express API in `backends/botz.ai` plus static frontend in `www/botz.ai`. Other `www/*` sites are static-only; `backends/zoto.io` has no `index.js` yet.

### Dependencies

Use **Yarn v1** (lockfiles at repo root and per package). Install before first run:

- `yarn install` (repo root — `concurrently` / `nodemon`)
- `yarn --cwd backends/botz.ai install`
- `yarn --cwd www/botz.ai install`

There is **no** ESLint, test runner, or `lint`/`test` npm scripts in this repo. Use `node --check backends/botz.ai/index.js` for a quick syntax check.

### Environment

Copy `backends/botz.ai/example.env` to `backends/botz.ai/.env` and set:

- `OPENAI_API_KEY`, `SHARED_SECRET` (required at startup; process exits if missing)
- `NEWS_SOURCE` — `hn` (default, keyless HN Algolia) or `thenewsapi` (requires `NEWS_API_KEY`)
- `CACHE_DIR` — use a writable path under the repo for local dev, e.g. `/workspace/backends/botz.ai/cache` (not `/var/lib/cache` unless that directory exists)

Optional: `backends/discord/.env` from `example.env` for the Discord bot (needs `DISCORD_TOKEN`, `DISCORD_APPLICATION_ID`).

### Run (botz.ai)

From repo root after deps + `.env`:

```bash
yarn start:dev
```

- Frontend: http://localhost:8080 (http-server; proxies `/editorials`, `/archive`, `/cache` to the API)
- API: http://localhost:3000

Run in a **tmux** session for long-lived dev (`botz-dev` or similar). Nodemon restarts the API when cache files change.

### Cached editorials without live APIs

Fresh `/editorials` generation calls NewsAPI and OpenAI. For UI/API wiring tests without real keys, use placeholder keys in `.env` and add several hourly cache files under `CACHE_DIR` named `YYYY-MM-DD-HH.json` (see existing production cache layout). **Navigation logic can throw if fewer than ~4 cache JSON files exist** when serving cached editorials (edge case in `getNextAndPreviousFilenames`).

### Production deploy (droplet)

`scripts/deploy-sites.sh` **never** runs `docker build`, `compose build`, or recreates containers. It copies changed runtime files into running services via `scripts/deploy-in-container.py`, updates `COMMIT_SHA`, restarts (or `nginx -s reload`), and rolls back on health failure. Dependency, Dockerfile, or compose volume changes require Andrew’s approval for a manual image rebuild.

### auth.botz.ai (Docker / production)

Central SSO broker: compose fragment `compose/projects/auth.yml`, nginx project `projects/botz.ai/auth/`. Source is in-repo at `backends/auth`. Secrets in `backends/auth/.env` from `backends/auth/.env.example`. Required: `AUTH_SESSION_SECRET`, `AUTH_SECRETS_KEY`, `AUTH_GITHUB_CLIENT_ID`, `AUTH_GITHUB_CLIENT_SECRET`. Listens on port **8790**; health at `/health`. Shared session cookie Domain=`.botz.ai`. Do not set `AUTH_DEMO` in production. Pipeline deploy includes `auth` in `scripts/deploy-sites.sh`. Other sites are not wired to this broker in the first PR.

### analysis.botz.ai (Docker / production)

Hosted **model-analysis-tools** site: compose fragment `compose/projects/analysis.yml`, nginx project `projects/botz.ai/analysis/`. Private source at `backends/model-analysis-tools` (gitignored); secrets in `backends/analysis/.env` from `backends/analysis/.env.example`. Required for full SSO: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `ANALYSIS_SESSION_SECRET`, plus optional `ANALYSIS_API_KEY`, `CURSOR_API_KEY`, `TYPESAFE_API_KEY` / `JEV_API_KEY`. The app listens on port **8780** (`ANALYSIS_PORT`); health at `/health` and `/api/health`. Starts without GitHub OAuth env and serves public pages (SSO routes return 503 until configured). Pipeline deploy includes `analysis` in `scripts/deploy-sites.sh` with the same source-refresh pattern as studio.

### Docker (optional)

`docker compose up` merges `compose/projects/*.yml` (today, studio, analysis, botz-mcp, swarm, etc.); requires real `.env` files and TLS-capable nginx image. Local dev for botz.ai is usually simpler with `yarn start:dev`.

### Other sites

- `yarn start:zoto:dev` — zoto frontend works; backend entrypoint is missing.
- `yarn start:today:dev` — today.zoto.io UI + API; news via Hacker News Algolia (no `NEWS_API_KEY`). Copy `backends/today.zoto.io/.env.example` to `.env` for optional camera keys only.
- Static demos: serve `www/halt.sh`, `www/k8s.com.au`, etc. with any static file server.
