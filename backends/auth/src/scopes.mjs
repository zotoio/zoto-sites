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

/**
 * A later token request may keep or shrink the original authorization scope.
 * It cannot add a site scope that the original grant left out.
 * Returns null when the request tries to widen the original site scopes.
 */
export function boundScope(original, requested) {
  const originalParts = parseScope(original);
  const requestedParts = parseScope(requested);
  if (!requestedParts.length) return originalParts.join(" ");
  const originalSites = originalParts.filter((item) => SITE_SCOPES.includes(item));
  const requestedSites = requestedParts.filter((item) => SITE_SCOPES.includes(item));
  if (originalSites.length && requestedSites.some((site) => !originalSites.includes(site))) {
    return null;
  }
  return requestedParts.join(" ");
}

export function scopesSupported() {
  return [...OIDC_SCOPES, ...SITE_SCOPES];
}
