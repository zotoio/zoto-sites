import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withApp, cookieJar, req, pkcePair } from "./helpers.mjs";
import { loadStore, saveStore, storePath } from "../src/store.mjs";
import { issueSessionCookie, issueTenantCookie, SESSION_COOKIE, TENANT_COOKIE } from "../src/cookies.mjs";
import { encryptSecret, decryptSecret } from "../src/crypto.mjs";

test("health is public", async () => {
  await withApp({}, async (ctx) => {
    const res = await req(ctx.origin, "/health");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
  });
});

test("OIDC discovery and JWKS are published", async () => {
  await withApp({}, async (ctx) => {
    const disco = await (await req(ctx.origin, "/.well-known/openid-configuration")).json();
    assert.equal(disco.code_challenge_methods_supported[0], "S256");
    const jwks = await (await req(ctx.origin, "/jwks.json")).json();
    assert.equal(jwks.keys[0].alg, "RS256");
  });
});

test("authorization code + PKCE issues tokens; wrong verifier is rejected", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=wyvern8", { jar });
    const { verifier, challenge } = pkcePair();
    const state = "state-1";
    const nonce = "nonce-1";
    const redirectUri = `${ctx.origin}/cb`;
    const store = loadStore(ctx.dataDir);
    store.clients.analysis.redirect_uris.push(redirectUri);
    saveStore(ctx.dataDir, store);

    const auth = await req(
      ctx.origin,
      `/oauth/authorize?client_id=analysis&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=${state}&nonce=${nonce}`,
      { jar },
    );
    assert.equal(auth.status, 302);
    const loc = new URL(auth.headers.get("location"));
    assert.equal(loc.searchParams.get("state"), state);
    const code = loc.searchParams.get("code");

    const bad = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: "analysis",
        code_verifier: "wrong-verifier-wrong-verifier-wrong-verifie",
      },
    });
    assert.equal(bad.status, 400);

    const auth2 = await req(
      ctx.origin,
      `/oauth/authorize?client_id=analysis&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=${state}&nonce=${nonce}`,
      { jar },
    );
    const code2 = new URL(auth2.headers.get("location")).searchParams.get("code");
    const good = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "authorization_code",
        code: code2,
        redirect_uri: redirectUri,
        client_id: "analysis",
        code_verifier: verifier,
      },
    });
    assert.equal(good.status, 200);
    const tokens = await good.json();
    assert.ok(tokens.access_token);
    assert.ok(tokens.id_token);
    const info = await req(ctx.origin, "/oauth/userinfo", { headers: { authorization: `Bearer ${tokens.access_token}` } });
    assert.equal(info.status, 200);
    const profile = await info.json();
    assert.equal(profile.login, "wyvern8");
  });
});

test("authorize rejects missing state or nonce", async () => {
  await withApp({}, async (ctx) => {
    const { challenge } = pkcePair();
    const res = await req(
      ctx.origin,
      `/oauth/authorize?client_id=botz-cli&redirect_uri=${encodeURIComponent("http://127.0.0.1:9/callback")}&code_challenge=${challenge}&code_challenge_method=S256`,
    );
    assert.equal(res.status, 400);
  });
});

test("tampered session cookie is refused", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=wyvern8", { jar });
    const original = jar.get("botz_session");
    jar.set("botz_session", original.slice(0, -4) + "xxxx");
    const res = await req(ctx.origin, "/oauth/session", { jar });
    assert.equal(res.status, 401);
  });
});

test("cross-tenant denial: acme admin cannot open another tenant identity page via forged tenant cookie", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=alex-admin", { jar });
    const res = await req(ctx.origin, "/identity", { jar });
    assert.equal(res.status, 200);
    const iam = await req(ctx.origin, "/iam", { jar });
    assert.equal(iam.status, 403);
    const forged = issueTenantCookie(ctx.app.cfg, "zotoio");
    jar.set(TENANT_COOKIE, forged);
    const session = await req(ctx.origin, "/oauth/session", { jar });
    assert.equal(session.status, 403);
    const other = await req(ctx.origin, "/identity?org=zotoio", { jar });
    assert.equal(other.status, 200);
    const html = await other.text();
    assert.match(html, /acme-partner/);
    assert.doesNotMatch(html, /Org: zotoio/);
  });
});

test("provider policy: org admin cannot pick a provider the superadmin disallowed", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=alex-admin", { jar });
    const res = await req(ctx.origin, "/identity/wizard", {
      method: "POST",
      jar,
      body: { step: "1", provider: "oidc" },
    });
    assert.equal(res.status, 403);
  });
});

test("device code expires", async () => {
  await withApp({ deviceTtlMs: 30 }, async (ctx) => {
    const start = await req(ctx.origin, "/cli/device", { method: "POST", body: { client_id: "botz-cli" } });
    const data = await start.json();
    await new Promise((r) => setTimeout(r, 50));
    const poll = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: data.device_code,
        client_id: "botz-cli",
      },
    });
    const body = await poll.json();
    assert.equal(body.error, "expired_token");
  });
});

test("device code login succeeds after browser approval", async () => {
  await withApp({}, async (ctx) => {
    const start = await req(ctx.origin, "/cli/device", { method: "POST", body: { client_id: "botz-cli" } });
    const data = await start.json();
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=wyvern8", { jar });
    const approve = await req(ctx.origin, "/device", { method: "POST", jar, body: { user_code: data.user_code } });
    assert.equal(approve.status, 200);
    const poll = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: data.device_code,
        client_id: "botz-cli",
      },
    });
    assert.equal(poll.status, 200);
  });
});

test("state mismatch on IdP callback is rejected", async () => {
  await withApp({}, async (ctx) => {
    const res = await req(ctx.origin, "/sso/github/callback?code=demo&state=nope");
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.match(html, /State mismatch/);
  });
});

test("email lookup shows discovery before starting the provider", async () => {
  await withApp({}, async (ctx) => {
    const lookup = await req(ctx.origin, "/login?email=alex@acme-partner.example&lookup=1");
    assert.equal(lookup.status, 200);
    const html = await lookup.text();
    assert.match(html, /acme-partner/);
    assert.match(html, /Microsoft Entra ID/);
    assert.match(html, /name="continue"/);
  });
});

test("discovery endpoint maps acme-partner.example to Entra", async () => {
  await withApp({}, async (ctx) => {
    const res = await req(ctx.origin, "/api/discover?email=alex@acme-partner.example");
    const body = await res.json();
    assert.equal(body.tenant, "acme-partner");
    assert.equal(body.provider, "entra");
  });
});

test("public login never enumerates tenants", async () => {
  await withApp({ demo: false, sessionSecret: "test-session-secret-test-session-secret", secretsKey: "22".repeat(32) }, async (ctx) => {
    const html = await (await req(ctx.origin, "/login")).text();
    assert.match(html, /Organisation \(optional\)/);
    assert.match(html, /name="org"/);
    assert.doesNotMatch(html, /Or choose your organisation/);
    assert.doesNotMatch(html, /href="\/login\?org=/);
    assert.doesNotMatch(html, /acme-partner|northwind|demo-sandbox/);
    assert.doesNotMatch(html, /Demo: wyvern8/);
  });
});

test("unknown domain and org discovery fall back to GitHub without revealing existence", async () => {
  await withApp({}, async (ctx) => {
    const unknownEmail = await (await req(ctx.origin, "/api/discover?email=nobody@unknown.example")).json();
    assert.equal(unknownEmail.tenant, null);
    assert.equal(unknownEmail.provider, "github");
    assert.equal(unknownEmail.reason, "default");

    const unknownOrg = await (await req(ctx.origin, "/api/discover?org=no-such-org")).json();
    assert.equal(unknownOrg.tenant, null);
    assert.equal(unknownOrg.provider, "github");
    assert.equal(unknownOrg.reason, "default");

  });
  await withApp({ demo: false, sessionSecret: "test-session-secret-test-session-secret", secretsKey: "22".repeat(32) }, async (ctx) => {
    const lookup = await req(ctx.origin, "/login?email=nobody@unknown.example&org=no-such-org&lookup=1");
    assert.equal(lookup.status, 200);
    const html = await lookup.text();
    assert.match(html, /Continue with GitHub/);
    assert.doesNotMatch(html, /no-such-org →/);
    assert.doesNotMatch(html, /unknown\.example →/);
    assert.doesNotMatch(html, /zotoio/);
    assert.doesNotMatch(html, /acme-partner|northwind|demo-sandbox/);
  });
});

test("access request approval writes per-site grants", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=wyvern8", { jar });
    const store = loadStore(ctx.dataDir);
    const id = store.accessRequests[0].id;
    const res = await req(ctx.origin, "/access-requests/decide", {
      method: "POST",
      jar,
      body: { id, decision: "approve", analysis: "on", mcp: "on" },
    });
    assert.equal(res.status, 302);
    const next = loadStore(ctx.dataDir);
    assert.deepEqual(next.grants["github:newbie:zotoio"].sites, ["analysis", "mcp"]);
  });
});

test("login rejects an unregistered redirect_uri", async () => {
  await withApp({}, async (ctx) => {
    const { challenge } = pkcePair();
    const evil = await req(
      ctx.origin,
      `/login?provider=github&client_id=analysis&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&code_challenge=${challenge}&code_challenge_method=S256&state=st&nonce=nn&continue=1`,
    );
    assert.equal(evil.status, 400);
    const body = await evil.json();
    assert.equal(body.error, "invalid_request");
    assert.match(body.error_description, /redirect_uri/);

    const allowed = await req(
      ctx.origin,
      `/login?provider=github&client_id=analysis&redirect_uri=${encodeURIComponent("https://analysis.botz.ai/auth/callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=st&nonce=nn&continue=1`,
    );
    assert.equal(allowed.status, 302);
    assert.match(allowed.headers.get("location") || "", /\/sso\/github\/callback/);
  });
});

test("OIDC identity named like a superadmin login is not a superadmin", async () => {
  const hold = { fetchImpl: async () => jsonResponse(404, {}) };
  await withApp({
    demo: false,
    mockProviders: false,
    fetchImpl: (...args) => hold.fetchImpl(...args),
  }, async (ctx) => {
    await req(ctx.origin, "/health");
    const store = loadStore(ctx.dataDir);
    store.tenants.zotoio.policy = { allowedProviders: ["github", "oidc"], orgAdminMayConfigure: true };
    store.tenants.zotoio.activeProvider = "oidc";
    store.tenants.zotoio.providers.oidc = {
      tenantId: "https://issuer.test",
      issuer: "https://issuer.test",
      clientId: "oidc-client",
      clientSecretEnc: encryptSecret(ctx.app.cfg.secretsKey, "oidc-secret"),
    };
    saveStore(ctx.dataDir, store);

    let nonce = "";
    hold.fetchImpl = async (url) => {
      const href = String(url);
      if (href.includes("/.well-known/openid-configuration")) {
        return jsonResponse(200, {
          authorization_endpoint: "https://issuer.test/authorize",
          token_endpoint: "https://issuer.test/token",
          userinfo_endpoint: "https://issuer.test/userinfo",
        });
      }
      if (href.includes("/token")) {
        const id = `h.${Buffer.from(JSON.stringify({ nonce, sub: "wyvern8", name: "wyvern8" })).toString("base64url")}.s`;
        return jsonResponse(200, { access_token: "tok", id_token: id });
      }
      if (href.includes("/userinfo")) {
        return jsonResponse(200, { sub: "wyvern8", name: "wyvern8" });
      }
      return jsonResponse(404, {});
    };

    const jar = cookieJar();
    const start = await req(ctx.origin, "/login?org=zotoio&continue=1", { jar });
    assert.equal(start.status, 302);
    const loc = new URL(start.headers.get("location"));
    nonce = loc.searchParams.get("nonce");
    const state = loc.searchParams.get("state");
    const callback = await req(ctx.origin, `/sso/oidc/callback?code=oidc-code&state=${state}`, { jar });
    assert.equal(callback.status, 302);
    const session = await req(ctx.origin, "/oauth/session", { jar });
    assert.equal(session.status, 200);
    const profile = await session.json();
    assert.equal(profile.login, "wyvern8");
    assert.equal(profile.provider, "oidc");
    assert.equal(profile.superadmin, false);
    const iam = await req(ctx.origin, "/iam", { jar });
    assert.equal(iam.status, 403);
  });
});

test("provider callback does not overwrite a concurrent store write", async () => {
  const hold = { fetchImpl: async () => jsonResponse(404, {}, { get: () => null }) };
  await withApp({
    demo: false,
    mockProviders: false,
    githubClientId: "gh-id",
    githubClientSecret: "gh-secret",
    githubOauthBase: "https://github.test",
    githubApiBase: "https://api.github.test",
    fetchImpl: (...args) => hold.fetchImpl(...args),
  }, async (ctx) => {
    let release;
    let started;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const startedP = new Promise((resolve) => {
      started = resolve;
    });
    hold.fetchImpl = async (url) => {
      const href = String(url);
      if (href.includes("access_token")) {
        started();
        await gate;
        return jsonResponse(200, { access_token: "tok" }, { get: () => null });
      }
      if (href.endsWith("/user")) {
        return jsonResponse(200, { login: "octocat", email: "octo@example.com", name: "Octo", id: 1 }, { get: () => null });
      }
      if (href.includes("/user/emails") || href.includes("/user/teams")) {
        return jsonResponse(200, [], { get: () => null });
      }
      return jsonResponse(404, {}, { get: () => null });
    };

    const jar = cookieJar();
    const start = await req(ctx.origin, "/login?provider=github&continue=1", { jar });
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const callbackP = req(ctx.origin, `/sso/github/callback?code=gh-code&state=${state}`, { jar });
    await startedP;
    const deviceP = req(ctx.origin, "/cli/device", { method: "POST", body: { client_id: "botz-cli" } });
    release();
    const callback = await callbackP;
    assert.equal(callback.status, 302);
    const device = await deviceP;
    assert.equal(device.status, 200);
    const deviceBody = await device.json();
    const store = loadStore(ctx.dataDir);
    assert.ok(Object.values(store.sessions).some((row) => store.users[row.userId]?.login === "octocat"));
    assert.ok(Object.values(store.device).some((row) => row.device === deviceBody.device_code));
  });
});

test("wizard test sign-in uses draft credentials rather than installed ones", async () => {
  const hold = { fetchImpl: async () => jsonResponse(404, {}) };
  await withApp({
    demo: false,
    mockProviders: false,
    entraLoginBase: "https://login.test",
    graphBase: "https://graph.test",
    fetchImpl: (...args) => hold.fetchImpl(...args),
  }, async (ctx) => {
    await req(ctx.origin, "/health");
    seedGitHubAdmin(ctx);
    const store = loadStore(ctx.dataDir);
    store.tenants.zotoio.policy = { allowedProviders: ["github", "entra"], orgAdminMayConfigure: true };
    store.tenants.zotoio.providers.entra = {
      tenantId: "installed-tenant",
      clientId: "installed-client",
      clientSecretEnc: encryptSecret(ctx.app.cfg.secretsKey, "installed-secret"),
    };
    saveStore(ctx.dataDir, store);

    const jar = adminJar(ctx);
    await req(ctx.origin, "/identity/wizard", { method: "POST", jar, body: { step: "1", provider: "entra" } });
    await req(ctx.origin, "/identity/wizard", {
      method: "POST",
      jar,
      body: {
        step: "3",
        tenantId: "draft-tenant",
        clientId: "draft-client",
        clientSecret: "draft-secret",
        domains: "zoto.io",
      },
    });

    let nonce = "";
    let sawDraft = false;
    hold.fetchImpl = async (url, init = {}) => {
      const href = String(url);
      if (href.includes("/oauth2/v2.0/token")) {
        const body = String(init.body || "");
        assert.match(body, /client_id=draft-client/);
        assert.match(body, /client_secret=draft-secret/);
        assert.doesNotMatch(body, /installed-client|installed-secret/);
        sawDraft = true;
        const id = `h.${Buffer.from(JSON.stringify({ nonce })).toString("base64url")}.s`;
        return jsonResponse(200, { access_token: "tok", id_token: id });
      }
      if (href.includes("/v1.0/me/memberOf")) return jsonResponse(200, { value: [] });
      if (href.includes("/v1.0/me")) return jsonResponse(200, { userPrincipalName: "admin@zoto.io", displayName: "Admin", mail: "admin@zoto.io" });
      return jsonResponse(404, {});
    };

    const start = await req(ctx.origin, "/identity/wizard", { method: "POST", jar, body: { step: "5" } });
    assert.equal(start.status, 302);
    const loc = new URL(start.headers.get("location"));
    nonce = loc.searchParams.get("nonce");
    const state = loc.searchParams.get("state");
    assert.equal(loc.searchParams.get("client_id"), "draft-client");
    const callback = await req(ctx.origin, `/sso/oidc/callback?code=entra-code&state=${state}`, { jar });
    assert.equal(callback.status, 302);
    assert.equal(sawDraft, true);
    const next = loadStore(ctx.dataDir);
    assert.equal(next.tenants.zotoio.lastTest.ok, true);
    assert.equal(next.tenants.zotoio.lastTest.draft.clientId, "draft-client");
  });
});

test("wizard draft client secret is encrypted at rest", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=alex-admin", { jar });
    await req(ctx.origin, "/identity/wizard", { method: "POST", jar, body: { step: "1", provider: "entra" } });
    const secret = "wizard-plaintext-secret-value";
    const saved = await req(ctx.origin, "/identity/wizard", {
      method: "POST",
      jar,
      body: {
        step: "3",
        tenantId: "draft-tenant",
        clientId: "draft-client",
        clientSecret: secret,
        domains: "acme-partner.example",
      },
    });
    assert.equal(saved.status, 302);
    const raw = readFileSync(storePath(ctx.dataDir), "utf8");
    assert.equal(raw.includes(secret), false);
    const store = loadStore(ctx.dataDir);
    const wiz = store.wizard["acme-partner"];
    assert.equal(wiz.clientSecret, undefined);
    assert.ok(wiz.clientSecretEnc);
    assert.equal(decryptSecret(ctx.app.cfg.secretsKey, wiz.clientSecretEnc), secret);
  });
});

test("CLI loopback authorize issues a code after demo sign-in", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=wyvern8", { jar });
    const { challenge } = pkcePair();
    const redirectUri = "http://127.0.0.1:53682/callback";
    const res = await req(
      ctx.origin,
      `/cli/authorize?client_id=botz-cli&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}&code_challenge_method=S256&state=cli-state&nonce=cli-nonce`,
      { jar },
    );
    assert.equal(res.status, 302);
    const loc = new URL(res.headers.get("location"));
    assert.equal(loc.origin + loc.pathname, redirectUri);
    assert.equal(loc.searchParams.get("state"), "cli-state");
    assert.ok(loc.searchParams.get("code"));
  });
});

function jsonResponse(status, body, headers = { get: () => null }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers,
  };
}

function seedGitHubAdmin(ctx) {
  const store = loadStore(ctx.dataDir);
  if (!store.tenants.zotoio) throw new Error("platform tenant missing");
  const sid = "admin-session";
  store.users["github:wyvern8"] = {
    id: "github:wyvern8",
    login: "wyvern8",
    email: "andrew@zoto.io",
    display: "wyvern8",
    provider: "github",
    superadmin: true,
    orgId: "zotoio",
  };
  store.memberships["github:wyvern8:zotoio"] = { orgRole: "org_admin", projects: { "*": "admin" } };
  store.sessions[sid] = { sid, userId: "github:wyvern8", tenantId: "zotoio", exp: Date.now() + 600_000 };
  saveStore(ctx.dataDir, store);
  ctx.adminSid = sid;
}

function adminJar(ctx) {
  const jar = cookieJar();
  jar.set(SESSION_COOKIE, issueSessionCookie(ctx.app.cfg, { sid: ctx.adminSid, userId: "github:wyvern8", tenantId: "zotoio", exp: Date.now() + 600_000 }));
  jar.set(TENANT_COOKIE, issueTenantCookie(ctx.app.cfg, "zotoio"));
  return jar;
}
