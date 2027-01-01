import test from "node:test";
import assert from "node:assert/strict";
import { pkceChallengeS256, seal, unseal, encryptSecret, decryptSecret } from "../src/crypto.mjs";
import { issueTenantCookie, readTenantCookie } from "../src/cookies.mjs";
import { mapRoles } from "../src/mapping.mjs";
import { discoverTenant, publicDiscovery } from "../src/discovery.mjs";
import { fetchGraphGroups, exchangeEntra } from "../src/providers/entra.mjs";
import { assertDemoAllowed, loadConfig } from "../src/config.mjs";
import { createAuthApp } from "../src/app.mjs";
import { isSuperadmin } from "../src/policy.mjs";
import { upsertUserFromClaims } from "../src/identity.mjs";

test("PKCE S256 challenge matches the verifier", () => {
  const verifier = "a".repeat(43);
  const challenge = pkceChallengeS256(verifier);
  assert.equal(challenge, pkceChallengeS256(verifier));
  assert.notEqual(challenge, pkceChallengeS256("b".repeat(43)));
});

test("sealed session cookie rejects tampering", () => {
  const secret = "unit-secret-unit-secret-unit-secret";
  const sealed = seal(secret, "session", { sid: "abc", exp: Date.now() + 10000 });
  assert.equal(unseal(secret, "session", sealed).sid, "abc");
  const tampered = sealed.slice(0, -2) + "aa";
  assert.equal(unseal(secret, "session", tampered), null);
});

test("sealed tenant cookie rejects other-tenant tampering", () => {
  const cfg = { sessionSecret: "unit-secret-unit-secret-unit-secret", sessionTtlMs: 60_000 };
  const sealed = issueTenantCookie(cfg, "acme-partner");
  assert.equal(readTenantCookie(cfg, sealed).tenantId, "acme-partner");
  assert.equal(readTenantCookie(cfg, sealed.slice(0, -2) + "aa"), null);
});

test("client secrets encrypt and decrypt without appearing in ciphertext", () => {
  const key = "33".repeat(32);
  const sealed = encryptSecret(key, "super-secret-value");
  assert.equal(decryptSecret(key, sealed), "super-secret-value");
  assert.equal(sealed.includes("super-secret-value"), false);
});

test("Entra group mapping: highest role wins and default applies", () => {
  const mapping = {
    rules: [
      { claim: "groups", value: "Botz-Org-Admins", orgRole: "org_admin", projectRole: "admin", projects: "*" },
      { claim: "groups", value: "Botz-Eval-Editors", orgRole: "member", projectRole: "editor", projects: ["core-evals"] },
      { claim: "groups", value: "Botz-Viewers", orgRole: "member", projectRole: "viewer", projects: "*" },
    ],
    defaults: { orgRole: "member", projectRole: "viewer", projects: "*" },
  };
  const mapped = mapRoles({ groups: ["Botz-Eval-Editors", "Botz-Viewers"] }, mapping);
  assert.equal(mapped.orgRole, "member");
  assert.equal(mapped.projects["core-evals"], "editor");
  assert.equal(mapped.projects["*"], "viewer");
  const admin = mapRoles({ groups: ["Botz-Org-Admins", "Botz-Viewers"] }, mapping);
  assert.equal(admin.orgRole, "org_admin");
  const none = mapRoles({ groups: [] }, mapping);
  assert.equal(none.orgRole, "member");
});

test("home-realm discovery by email domain and org", () => {
  const store = {
    tenants: {
      zotoio: { id: "zotoio", root: true, discoveryDomains: ["zoto.io"] },
      "acme-partner": { id: "acme-partner", discoveryDomains: ["acme-partner.example"] },
    },
  };
  assert.equal(discoverTenant(store, { email: "alex@acme-partner.example" }).tenant.id, "acme-partner");
  assert.equal(discoverTenant(store, { org: "zotoio" }).tenant.id, "zotoio");
});

test("public discovery falls back to GitHub without naming an unknown domain or org", () => {
  const store = {
    tenants: {
      zotoio: { id: "zotoio", root: true, discoveryDomains: ["zoto.io"], activeProvider: "github" },
      "acme-partner": {
        id: "acme-partner",
        discoveryDomains: ["acme-partner.example"],
        activeProvider: "entra",
        policy: { allowedProviders: ["github", "entra"] },
      },
    },
  };
  const known = publicDiscovery(store, { email: "alex@acme-partner.example" });
  assert.equal(known.matched, true);
  assert.equal(known.tenant, "acme-partner");
  assert.equal(known.provider, "entra");

  const unknownEmail = publicDiscovery(store, { email: "nobody@unknown.example" });
  assert.equal(unknownEmail.matched, false);
  assert.equal(unknownEmail.tenant, null);
  assert.equal(unknownEmail.provider, "github");
  assert.equal(unknownEmail.reason, "default");

  const unknownOrg = publicDiscovery(store, { org: "no-such-org" });
  assert.equal(unknownOrg.matched, false);
  assert.equal(unknownOrg.tenant, null);
  assert.equal(unknownOrg.provider, "github");
  assert.equal(unknownOrg.reason, "default");
});

test("superadmin allowlist matches GitHub identities only", () => {
  const cfg = loadConfig({ demo: true, superadminLogins: "wyvern8", sessionSecret: "x".repeat(16), secretsKey: "11".repeat(32) });
  const store = { users: {}, memberships: {}, grants: {} };
  const tenant = { id: "zotoio", mapping: {} };
  const oidc = upsertUserFromClaims(cfg, store, {
    provider: "oidc",
    subject: "wyvern8",
    login: "wyvern8",
    email: "wyvern8@idp.example",
    display: "wyvern8",
    groups: [],
    teams: [],
  }, tenant);
  const entra = upsertUserFromClaims(cfg, store, {
    provider: "entra",
    subject: "wyvern8@acme.example",
    login: "wyvern8",
    email: "wyvern8@acme.example",
    display: "wyvern8",
    groups: [],
    teams: [],
  }, tenant);
  const github = upsertUserFromClaims(cfg, store, {
    provider: "github",
    subject: "wyvern8",
    login: "wyvern8",
    email: "andrew@zoto.io",
    display: "wyvern8",
    groups: [],
    teams: [],
  }, tenant);
  assert.equal(oidc.superadmin, false);
  assert.equal(entra.superadmin, false);
  assert.equal(github.superadmin, true);
  assert.equal(isSuperadmin(cfg, oidc), false);
  assert.equal(isSuperadmin(cfg, entra), false);
  assert.equal(isSuperadmin(cfg, github), true);
  assert.equal(isSuperadmin(cfg, { provider: "oidc", login: "wyvern8", superadmin: true }), false);
});

test("AUTH_DEMO is refused on the production auth origin", () => {
  const cfg = loadConfig({ demo: true, publicOrigin: "https://auth.botz.ai" });
  assert.throws(() => assertDemoAllowed(cfg), /AUTH_DEMO cannot be enabled/);
  assert.throws(
    () => createAuthApp({
      demo: true,
      publicOrigin: "https://auth.botz.ai",
      sessionSecret: "test-session-secret-test-session-secret",
      secretsKey: "22".repeat(32),
    }),
    /AUTH_DEMO cannot be enabled/,
  );
  assert.doesNotThrow(() => assertDemoAllowed(loadConfig({ demo: true, publicOrigin: "http://127.0.0.1:8790" })));
});

test("Entra Graph memberOf paginates and collects ids and display names", async () => {
  const cfg = loadConfig({ graphBase: "https://graph.test", demo: true, sessionSecret: "x".repeat(16), secretsKey: "11".repeat(32) });
  const fetchImpl = async (url) => {
    if (String(url).includes("skiptoken")) {
      return { ok: true, json: async () => ({ value: [{ id: "g2", displayName: "Botz-Viewers" }] }) };
    }
    return {
      ok: true,
      json: async () => ({
        value: [{ id: "g1", displayName: "Botz-Eval-Editors" }],
        "@odata.nextLink": "https://graph.test/v1.0/me/memberOf?$skiptoken=1",
      }),
    };
  };
  const groups = await fetchGraphGroups(cfg, "token", fetchImpl);
  assert.deepEqual(groups, ["g1", "Botz-Eval-Editors", "g2", "Botz-Viewers"]);
});

test("exchangeEntra rejects a nonce mismatch", async () => {
  const cfg = loadConfig({
    demo: true,
    entraLoginBase: "https://login.test",
    graphBase: "https://graph.test",
    sessionSecret: "x".repeat(16),
    secretsKey: "11".repeat(32),
  });
  const idToken = `x.${Buffer.from(JSON.stringify({ nonce: "other" })).toString("base64url")}.y`;
  const fetchImpl = async (url) => {
    if (String(url).includes("/token")) {
      return { ok: true, json: async () => ({ access_token: "tok", id_token: idToken }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  const claims = await exchangeEntra(
    cfg,
    { tenantId: "tid", clientId: "cid", clientSecret: "sec" },
    { code: "c", verifier: "v", redirectUri: "https://auth.botz.ai/sso/oidc/callback", nonce: "expected", fetchImpl },
  );
  assert.equal(claims, null);
});

test("exchangeEntra rejects a missing nonce", async () => {
  const cfg = loadConfig({
    demo: true,
    entraLoginBase: "https://login.test",
    graphBase: "https://graph.test",
    sessionSecret: "x".repeat(16),
    secretsKey: "11".repeat(32),
  });
  const idToken = `x.${Buffer.from(JSON.stringify({ sub: "alex" })).toString("base64url")}.y`;
  const fetchImpl = async (url) => {
    if (String(url).includes("/token")) {
      return { ok: true, json: async () => ({ access_token: "tok", id_token: idToken }) };
    }
    return { ok: true, json: async () => ({ userPrincipalName: "alex@acme-partner.example" }) };
  };
  const claims = await exchangeEntra(
    cfg,
    { tenantId: "tid", clientId: "cid", clientSecret: "sec" },
    { code: "c", verifier: "v", redirectUri: "https://auth.botz.ai/sso/oidc/callback", nonce: "expected", fetchImpl },
  );
  assert.equal(claims, null);
});
