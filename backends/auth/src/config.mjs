export const SITES = ["analysis", "mcp", "swarm", "studio"];
export const PROVIDERS = ["github", "entra", "oidc"];
export const ORG_ROLES = ["member", "org_admin"];
export const PROJECT_ROLES = ["viewer", "editor", "admin"];

export function env(name, fallback = "") {
  const value = process.env[name];
  return value == null || value === "" ? fallback : String(value);
}

export function loadConfig(overrides = {}) {
  const publicOrigin = overrides.publicOrigin || env("AUTH_PUBLIC_ORIGIN", "http://127.0.0.1:8790");
  const demo = overrides.demo ?? env("AUTH_DEMO") === "1";
  const cookieSecure = overrides.cookieSecure ?? (env("AUTH_COOKIE_SECURE") === "1" || publicOrigin.startsWith("https://"));
  return {
    host: overrides.host || env("AUTH_HOST", "127.0.0.1"),
    port: Number(overrides.port || env("AUTH_PORT", "8790")),
    publicOrigin: publicOrigin.replace(/\/$/, ""),
    cookieDomain: overrides.cookieDomain ?? env("AUTH_COOKIE_DOMAIN", ""),
    cookieSecure,
    sessionSecret: overrides.sessionSecret || env("AUTH_SESSION_SECRET", demo ? "demo-session-secret-demo-session-secret" : ""),
    secretsKey: overrides.secretsKey || env("AUTH_SECRETS_KEY", demo ? "11".repeat(32) : ""),
    jwtPrivateKey: overrides.jwtPrivateKey || env("AUTH_JWT_PRIVATE_KEY", ""),
    dataDir: overrides.dataDir || env("AUTH_DATA_DIR", new URL("../data", import.meta.url).pathname),
    superadminLogins: (overrides.superadminLogins || env("AUTH_SUPERADMIN_LOGINS", "wyvern8"))
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    githubClientId: overrides.githubClientId ?? env("AUTH_GITHUB_CLIENT_ID"),
    githubClientSecret: overrides.githubClientSecret ?? env("AUTH_GITHUB_CLIENT_SECRET"),
    githubAllowedOrg: overrides.githubAllowedOrg ?? env("AUTH_GITHUB_ALLOWED_ORG"),
    githubOauthBase: overrides.githubOauthBase || env("AUTH_GITHUB_OAUTH_BASE", "https://github.com"),
    githubApiBase: overrides.githubApiBase || env("AUTH_GITHUB_API_BASE", "https://api.github.com"),
    graphBase: overrides.graphBase || env("AUTH_GRAPH_BASE", "https://graph.microsoft.com"),
    entraLoginBase: overrides.entraLoginBase || env("AUTH_ENTRA_LOGIN_BASE", "https://login.microsoftonline.com"),
    demo,
    deviceTtlMs: Number(overrides.deviceTtlMs || env("AUTH_DEVICE_TTL_MS", String(10 * 60 * 1000))),
    deviceIntervalSec: Number(overrides.deviceIntervalSec || env("AUTH_DEVICE_INTERVAL_SEC", "5")),
    accessTtlMs: 60 * 60 * 1000,
    refreshTtlMs: 30 * 24 * 60 * 60 * 1000,
    sessionTtlMs: 12 * 60 * 60 * 1000,
    codeTtlMs: 5 * 60 * 1000,
  };
}

export function githubConfigured(cfg) {
  return Boolean(cfg.githubClientId && cfg.githubClientSecret);
}

export function isProductionAuthOrigin(origin) {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.hostname === "auth.botz.ai";
  } catch {
    return String(origin || "").replace(/\/$/, "") === "https://auth.botz.ai";
  }
}

export function assertDemoAllowed(cfg) {
  if (cfg.demo && isProductionAuthOrigin(cfg.publicOrigin)) {
    throw new Error("AUTH_DEMO cannot be enabled when AUTH_PUBLIC_ORIGIN is https://auth.botz.ai");
  }
}
