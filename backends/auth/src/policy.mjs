export function isGitHubIdentity(user) {
  return Boolean(user && user.provider === "github");
}

export function isSuperadmin(cfg, user) {
  if (!isGitHubIdentity(user)) return false;
  if (user.superadmin) return true;
  return cfg.superadminLogins.includes(String(user.login || "").toLowerCase());
}

export function membership(store, userId, tenantId) {
  return store.memberships[`${userId}:${tenantId}`] || null;
}

export function isOrgAdmin(store, user, tenantId) {
  const row = membership(store, user.id, tenantId);
  return row?.orgRole === "org_admin";
}

export function canConfigureProvider(cfg, store, user, tenant) {
  if (!user || !tenant) return false;
  if (isSuperadmin(cfg, user)) return true;
  if (!tenant.policy?.orgAdminMayConfigure) return false;
  return isOrgAdmin(store, user, tenant.id);
}

export function providerAllowed(tenant, provider) {
  const allowed = tenant?.policy?.allowedProviders || ["github"];
  return allowed.includes(provider);
}

export function grantedSites(store, user, tenantId) {
  if (!user) return [];
  if (isSuperadmin({ superadminLogins: [] }, user) || (isGitHubIdentity(user) && user.superadmin)) {
    return ["analysis", "mcp", "swarm", "studio"];
  }
  const key = `${user.id}:${tenantId || user.orgId || ""}`;
  const row = store.grants[key] || store.grants[user.id];
  return Array.isArray(row?.sites) ? row.sites : [];
}

export function assertTenantAccess(cfg, store, user, tenantId) {
  if (!user) return { ok: false, status: 401, error: "sign_in_required" };
  if (isSuperadmin(cfg, user)) return { ok: true };
  if (membership(store, user.id, tenantId) || user.orgId === tenantId) return { ok: true };
  return { ok: false, status: 403, error: "cross_tenant_denied" };
}
