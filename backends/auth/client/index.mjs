/**
 * Shared Botz CLI auth client (ESM, no runtime deps).
 * CLIs adopt this in follow-up PRs: model-analysis, botz-mcp-swarm-cli, botz-cli.
 *
 * Token storage: OS keychain when `AUTH_TOKEN_STORE=keychain` is implemented by the
 * host CLI; otherwise ~/.config/botz/auth.json mode 0600. Access tokens are short-lived.
 * CI keeps BOTZ_API_KEY / SWARM_TOKEN.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge, method: "S256" };
}

export function tokenPath() {
  return join(homedir(), ".config", "botz", "auth.json");
}

export function saveTokens(tokens, path = tokenPath()) {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(tokens, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function loadTokens(path = tokenPath()) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

export function clearTokens(path = tokenPath()) {
  if (existsSync(path)) unlinkSync(path);
}

async function postForm(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function loginLoopback({ issuer, clientId = "botz-cli", openBrowser } = {}) {
  const { verifier, challenge } = pkce();
  const state = randomBytes(16).toString("hex");
  const server = createServer();
  const port = await new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
    server.on("error", reject);
  });
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const authorize = new URL("/cli/authorize", issuer);
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("nonce", randomBytes(16).toString("hex"));
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("login_timeout")), 180000);
    server.on("request", (req, res) => {
      const url = new URL(req.url, redirectUri);
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("Signed in. You can close this window.");
      clearTimeout(timer);
      server.close();
      if (url.searchParams.get("state") !== state) reject(new Error("state_mismatch"));
      else resolve(url.searchParams.get("code"));
    });
    if (openBrowser) openBrowser(authorize.toString());
  });
  const exchanged = await postForm(new URL("/oauth/token", issuer), {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
  });
  if (!exchanged.ok) throw new Error(exchanged.data.error || "token_exchange_failed");
  saveTokens({ ...exchanged.data, issuer, clientId });
  return exchanged.data;
}

export async function loginDevice({ issuer, clientId = "botz-cli", onCode } = {}) {
  const start = await postForm(new URL("/cli/device", issuer), { client_id: clientId });
  if (!start.ok) throw new Error(start.data.error || "device_start_failed");
  onCode?.(start.data);
  const interval = (start.data.interval || 5) * 1000;
  const deadline = Date.now() + (start.data.expires_in || 600) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    const poll = await postForm(new URL("/oauth/token", issuer), {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: start.data.device_code,
      client_id: clientId,
    });
    if (poll.ok) {
      saveTokens({ ...poll.data, issuer, clientId });
      return poll.data;
    }
    if (poll.data.error === "authorization_pending") continue;
    if (poll.data.error === "slow_down") {
      await new Promise((r) => setTimeout(r, interval));
      continue;
    }
    throw new Error(poll.data.error || "device_login_failed");
  }
  throw new Error("expired_token");
}

export async function whoami({ issuer } = {}) {
  const tokens = loadTokens();
  if (!tokens?.access_token) return null;
  const res = await fetch(new URL("/oauth/userinfo", issuer || tokens.issuer), {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!res.ok) return null;
  return res.json();
}

export async function logout({ issuer } = {}) {
  const tokens = loadTokens();
  if (tokens?.refresh_token) {
    await postForm(new URL("/oauth/revoke", issuer || tokens.issuer), { token: tokens.refresh_token });
  }
  clearTokens();
}

export async function switchOrg(org) {
  const tokens = loadTokens() || {};
  tokens.org = org;
  saveTokens(tokens);
  return tokens;
}

export async function switchProject(project) {
  const tokens = loadTokens() || {};
  tokens.project = project;
  saveTokens(tokens);
  return tokens;
}
