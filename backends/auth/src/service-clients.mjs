import { SITES } from "./config.mjs";
import { randomToken, safeEqual, sha256 } from "./crypto.mjs";
import { parseScope, narrowSites } from "./scopes.mjs";

export function hashClientSecret(secret) {
  return sha256(String(secret || ""));
}

export function verifyClientSecret(secret, secretHash) {
  if (!secret || !secretHash) return false;
  return safeEqual(hashClientSecret(secret), secretHash);
}

export function createServiceClient(store, { orgId, name, sites, createdBy }) {
  const clientId = `svc_${randomToken(12)}`;
  const secret = randomToken(32);
  const granted = (sites || []).filter((site) => SITES.includes(site));
  store.serviceClients[clientId] = {
    clientId,
    orgId,
    name: String(name || "CI client").slice(0, 80),
    secretHash: hashClientSecret(secret),
    sites: granted,
    createdBy,
    createdAt: new Date().toISOString(),
    rotatedAt: null,
    revoked: false,
  };
  return { client: store.serviceClients[clientId], secret };
}

export function rotateServiceClient(store, clientId) {
  const client = store.serviceClients[clientId];
  if (!client || client.revoked) return null;
  const secret = randomToken(32);
  client.secretHash = hashClientSecret(secret);
  client.rotatedAt = new Date().toISOString();
  revokeClientTokens(store, clientId);
  return { client, secret };
}

export function revokeServiceClient(store, clientId) {
  const client = store.serviceClients[clientId];
  if (!client) return null;
  client.revoked = true;
  client.revokedAt = new Date().toISOString();
  revokeClientTokens(store, clientId);
  return client;
}

export function revokeClientTokens(store, clientId) {
  for (const [key, row] of Object.entries(store.access || {})) {
    if (row?.clientId === clientId && row.kind === "client_credentials") delete store.access[key];
  }
}

export function findServiceClient(store, clientId) {
  return store.serviceClients?.[clientId] || null;
}

export function authenticateServiceClient(store, clientId, secret) {
  const client = findServiceClient(store, clientId);
  if (!client || client.revoked) return null;
  if (!verifyClientSecret(secret, client.secretHash)) return null;
  return client;
}

export function serviceClientSites(client, scope) {
  return narrowSites(client?.sites || [], scope);
}

export function publicServiceClient(client) {
  if (!client) return null;
  return {
    clientId: client.clientId,
    orgId: client.orgId,
    name: client.name,
    sites: client.sites || [],
    createdAt: client.createdAt,
    rotatedAt: client.rotatedAt,
    revoked: Boolean(client.revoked),
  };
}

export function requestedSiteScopes(scope) {
  return parseScope(scope).filter((item) => SITES.includes(item));
}
