import { SITES } from "./config.mjs";

export const SITE_SCOPES = [...SITES];
export const OIDC_SCOPES = ["openid", "profile", "email"];

export function parseScope(value) {
  return String(value || "")
    .split(/[\s+]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Site scopes only narrow existing grants. Roles and grants still decide access. */
export function narrowSites(granted, scope) {
  const allowed = Array.isArray(granted) ? granted : [];
  const requested = parseScope(scope).filter((item) => SITE_SCOPES.includes(item));
  if (!requested.length) return [...allowed];
  return allowed.filter((site) => requested.includes(site));
}

export function scopesSupported() {
  return [...OIDC_SCOPES, ...SITE_SCOPES];
}
