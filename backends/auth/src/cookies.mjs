import { seal, unseal } from "./crypto.mjs";

export const SESSION_COOKIE = "botz_session";
export const STATE_COOKIE = "botz_oauth";
export const TENANT_COOKIE = "botz_tenant";

export function parseCookies(header = "") {
  const out = {};
  for (const part of String(header).split(";")) {
    const eq = part.indexOf("=");
    if (eq < 1) continue;
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

export function cookieHeader(name, value, cfg, { maxAge = 43200, domain = true } = {}) {
  const bits = [
    `${name}=${encodeURIComponent(value)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (cfg.cookieSecure) bits.push("Secure");
  if (domain && cfg.cookieDomain) bits.push(`Domain=${cfg.cookieDomain}`);
  return bits.join("; ");
}

export function clearCookie(name, cfg, domain = true) {
  return cookieHeader(name, "", cfg, { maxAge: 0, domain });
}

export function issueSessionCookie(cfg, session) {
  return seal(cfg.sessionSecret, "session", session);
}

export function readSessionCookie(cfg, token) {
  const data = unseal(cfg.sessionSecret, "session", token);
  if (!data?.sid || !data.exp || data.exp < Date.now()) return null;
  return data;
}

export function issueStateCookie(cfg, payload) {
  return seal(cfg.sessionSecret, "oauth-state", payload);
}

export function readStateCookie(cfg, token) {
  const data = unseal(cfg.sessionSecret, "oauth-state", token);
  if (!data?.state || !data.exp || data.exp < Date.now()) return null;
  return data;
}

export function issueTenantCookie(cfg, tenantId) {
  return seal(cfg.sessionSecret, "tenant", { tenantId, exp: Date.now() + cfg.sessionTtlMs });
}

export function readTenantCookie(cfg, token) {
  const data = unseal(cfg.sessionSecret, "tenant", token);
  if (!data?.tenantId || !data.exp || data.exp < Date.now()) return null;
  return data;
}
