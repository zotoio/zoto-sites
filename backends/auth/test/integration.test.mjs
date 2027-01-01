import test from "node:test";
import assert from "node:assert/strict";
import { withApp, cookieJar, req, pkcePair } from "./helpers.mjs";
import { loadStore, saveStore } from "../src/store.mjs";
import { issueTenantCookie, TENANT_COOKIE } from "../src/cookies.mjs";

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
