import { randomToken, sha256 } from "./crypto.mjs";
import { SITES } from "./config.mjs";
import { mapRoles } from "./mapping.mjs";
import { audit } from "./store.mjs";
import { isSuperadmin } from "./policy.mjs";

export function userIdFor(claims) {
  if (claims.provider === "github") return `github:${claims.login}`;
  return `${claims.provider}:${claims.subject}`;
}

export function upsertUserFromClaims(cfg, store, claims, tenant) {
  const id = userIdFor(claims);
  const existing = store.users[id] || {};
  const mapped = mapRoles(claims, tenant.mapping);
  const githubIdentity = claims.provider === "github";
  const superadmin = githubIdentity && (
    cfg.superadminLogins.includes(String(claims.login || "").toLowerCase()) || Boolean(existing.superadmin)
  );
  store.users[id] = {
    ...existing,
    id,
    login: claims.login,
    email: claims.email,
    display: claims.display,
    provider: claims.provider,
    orgId: tenant.id,
    superadmin,
    groups: claims.groups || [],
    teams: claims.teams || [],
  };
  store.memberships[`${id}:${tenant.id}`] = {
    orgRole: superadmin ? "org_admin" : mapped.orgRole,
    projects: mapped.projects,
  };
  if (!store.grants[`${id}:${tenant.id}`] && superadmin) {
    store.grants[`${id}:${tenant.id}`] = { sites: [...SITES] };
  }
  return store.users[id];
}

export function openSession(cfg, store, user, tenant) {
  const sid = randomToken(24);
  store.sessions[sid] = {
    sid,
    userId: user.id,
    tenantId: tenant.id,
    exp: Date.now() + cfg.sessionTtlMs,
  };
  return { sid, userId: user.id, tenantId: tenant.id, exp: Date.now() + cfg.sessionTtlMs };
}

export function sessionUser(store, session) {
  if (!session?.sid) return null;
  const row = store.sessions[session.sid];
  if (!row || row.exp < Date.now()) return null;
  const user = store.users[row.userId];
  if (!user) return null;
  return { user, tenantId: row.tenantId, session: row };
}

export function issueAuthCode(store, cfg, payload) {
  const code = randomToken(24);
  store.codes[sha256(code)] = { ...payload, exp: Date.now() + cfg.codeTtlMs };
  return code;
}

export function consumeCode(store, code) {
  const key = sha256(String(code || ""));
  const row = store.codes[key];
  delete store.codes[key];
  if (!row || row.exp < Date.now()) return null;
  return row;
}

export function issueTokens(cfg, store, { user, tenantId, clientId, nonce, sites, roles, scope }) {
  const access = randomToken(32);
  const refresh = randomToken(32);
  store.access[sha256(access)] = {
    userId: user.id,
    tenantId,
    clientId,
    sites,
    roles,
    nonce,
    scope: scope || "",
    exp: Date.now() + cfg.accessTtlMs,
  };
  store.refresh[sha256(refresh)] = {
    userId: user.id,
    tenantId,
    clientId,
    scope: scope || "",
    exp: Date.now() + cfg.refreshTtlMs,
  };
  return { access, refresh };
}

export function issueServiceToken(cfg, store, { client, sites, scope }) {
  const access = randomToken(32);
  store.access[sha256(access)] = {
    kind: "client_credentials",
    userId: `client:${client.clientId}`,
    tenantId: client.orgId,
    clientId: client.clientId,
    sites,
    roles: { orgRole: "service", projects: {} },
    scope: scope || "",
    exp: Date.now() + cfg.accessTtlMs,
  };
  return { access };
}

export function tokenProfile(cfg, store, row) {
  if (!row) return null;
  if (row.kind === "client_credentials") {
    const client = store.serviceClients?.[row.clientId];
    if (!client || client.revoked) return null;
    const sites = (row.sites || []).filter((site) => (client.sites || []).includes(site));
    return {
      sub: row.userId,
      client_id: row.clientId,
      org: row.tenantId,
      orgRole: "service",
      sites,
      scope: row.scope || sites.join(" "),
      token_type: "client_credentials",
    };
  }
  const user = store.users[row.userId];
  if (!user) return null;
  const profile = publicUser(cfg, store, user, row.tenantId);
  if (Array.isArray(row.sites)) {
    profile.sites = (profile.sites || []).filter((site) => row.sites.includes(site));
  }
  if (row.scope) profile.scope = row.scope;
  return profile;
}

export function logAudit(store, actor, tenantId, action, detail = {}) {
  const safe = { ...detail };
  for (const key of Object.keys(safe)) {
    if (/secret|token|password|verifier/i.test(key)) delete safe[key];
  }
  audit(store, { actor, tenantId, action, detail: safe });
}

export function publicUser(cfg, store, user, tenantId) {
  const membership = store.memberships[`${user.id}:${tenantId}`] || {};
  const grants = store.grants[`${user.id}:${tenantId}`] || { sites: isSuperadmin(cfg, user) ? [...SITES] : [] };
  return {
    sub: user.id,
    login: user.login,
    email: user.email,
    name: user.display,
    provider: user.provider,
    org: tenantId,
    orgRole: membership.orgRole || "member",
    projects: membership.projects || {},
    sites: grants.sites || [],
    superadmin: isSuperadmin(cfg, user),
  };
}
