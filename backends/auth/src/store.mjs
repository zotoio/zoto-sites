import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomToken } from "./crypto.mjs";

const EMPTY = () => ({
  tenants: {},
  users: {},
  memberships: {},
  grants: {},
  accessRequests: [],
  sessions: {},
  oauthStates: {},
  codes: {},
  refresh: {},
  access: {},
  device: {},
  clients: {},
  serviceClients: {},
  audit: [],
  wizard: {},
});

export function storePath(dataDir) {
  return join(dataDir, "auth-store.json");
}

export function loadStore(dataDir) {
  const path = storePath(dataDir);
  if (!existsSync(path)) return EMPTY();
  try {
    return { ...EMPTY(), ...JSON.parse(readFileSync(path, "utf8")) };
  } catch {
    return EMPTY();
  }
}

export function saveStore(dataDir, store) {
  const path = storePath(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomToken(4)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

export function withStore(dataDir, fn) {
  const store = loadStore(dataDir);
  const result = fn(store);
  saveStore(dataDir, store);
  return result;
}

const storeLocks = new Map();

/** Serialize store access so a stale in-memory snapshot cannot overwrite a later write. */
export function withStoreLock(dataDir, fn) {
  const previous = storeLocks.get(dataDir) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  storeLocks.set(dataDir, previous.then(() => current, () => current));
  return previous.then(fn, fn).finally(() => {
    release();
    if (storeLocks.get(dataDir) === current) storeLocks.delete(dataDir);
  });
}

export function audit(store, event) {
  store.audit.unshift({
    id: randomToken(8),
    at: new Date().toISOString(),
    ...event,
  });
  store.audit = store.audit.slice(0, 2000);
}

export function prune(store) {
  const now = Date.now();
  for (const bag of ["oauthStates", "codes", "refresh", "access", "sessions"]) {
    for (const [key, row] of Object.entries(store[bag] || {})) {
      if (!row?.exp || row.exp < now) delete store[bag][key];
    }
  }
  // Keep expired device codes until the CLI polls so the token endpoint can return expired_token.
  const deviceGraceMs = 60 * 60 * 1000;
  for (const [key, row] of Object.entries(store.device || {})) {
    if (!row?.exp || row.exp + deviceGraceMs < now) delete store.device[key];
  }
}
