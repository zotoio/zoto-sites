import test from "node:test";
import assert from "node:assert/strict";
import { withApp, cookieJar, req, pkcePair } from "./helpers.mjs";
import { loadStore, saveStore, storePath } from "../src/store.mjs";
import { readFileSync } from "node:fs";
import { boundScope, narrowSites } from "../src/scopes.mjs";
import { hashClientSecret } from "../src/service-clients.mjs";

test("site scopes only narrow existing grants", () => {
  assert.deepEqual(narrowSites(["analysis", "mcp", "swarm"], "analysis studio"), ["analysis"]);
  assert.deepEqual(narrowSites(["analysis"], ""), ["analysis"]);
  assert.deepEqual(narrowSites(["analysis"], "studio"), []);
  assert.equal(boundScope("analysis", "swarm"), null);
  assert.equal(boundScope("analysis swarm", "analysis"), "analysis");
  assert.equal(boundScope("analysis", ""), "analysis");
});

test("unsigned CLI authorize uses login discovery instead of jumping to GitHub", async () => {
  await withApp({ demo: false, sessionSecret: "test-session-secret-test-session-secret", secretsKey: "22".repeat(32) }, async (ctx) => {
    const { challenge } = pkcePair();
    const redirectUri = "http://127.0.0.1:53682/callback";
    const res = await req(
      ctx.origin,
      `/cli/authorize?client_id=botz-cli&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}&code_challenge_method=S256&state=cli-state&nonce=cli-nonce`,
    );
    assert.equal(res.status, 302);
    const loc = new URL(res.headers.get("location"), ctx.origin);
    assert.equal(loc.pathname, "/login");
    assert.equal(loc.searchParams.get("client_id"), "botz-cli");
    const html = await (await req(ctx.origin, loc.pathname + loc.search)).text();
    assert.match(html, /Organisation \(optional\)/);
    assert.match(html, /Work email/);
    assert.doesNotMatch(html, /acme-partner|northwind|demo-sandbox/);
  });
});

test("CLI authorize with an org hint starts that tenant provider", async () => {
  await withApp({}, async (ctx) => {
    const { challenge } = pkcePair();
    const redirectUri = "http://127.0.0.1:53682/callback";
    const res = await req(
      ctx.origin,
      `/cli/authorize?client_id=botz-cli&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}&code_challenge_method=S256&state=cli-state&nonce=cli-nonce&org=acme-partner`,
    );
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location") || "", /\/sso\/oidc\/callback/);
  });
});

test("CLI authorize with an unknown org falls back to GitHub", async () => {
  await withApp({}, async (ctx) => {
    const { challenge } = pkcePair();
    const redirectUri = "http://127.0.0.1:53682/callback";
    const res = await req(
      ctx.origin,
      `/cli/authorize?client_id=botz-cli&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}&code_challenge_method=S256&state=cli-state&nonce=cli-nonce&org=no-such-org`,
    );
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location") || "", /\/sso\/github\/callback/);
  });
});

test("authorization code tokens honour site scopes without granting extra sites", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=alex-admin", { jar });
    const { verifier, challenge } = pkcePair();
    const redirectUri = `${ctx.origin}/cb`;
    const store = loadStore(ctx.dataDir);
    store.clients.analysis.redirect_uris.push(redirectUri);
    saveStore(ctx.dataDir, store);
    const auth = await req(
      ctx.origin,
      `/oauth/authorize?client_id=analysis&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=st&nonce=nn&scope=analysis%20studio`,
      { jar },
    );
    const code = new URL(auth.headers.get("location")).searchParams.get("code");
    const token = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: "analysis",
        code_verifier: verifier,
      },
    });
    const tokens = await token.json();
    const info = await (await req(ctx.origin, "/oauth/userinfo", { headers: { authorization: `Bearer ${tokens.access_token}` } })).json();
    assert.deepEqual(info.sites, ["analysis"]);
    assert.equal(info.sites.includes("studio"), false);
  });
});

test("org admin client credentials: hashed secret, scoped token, rotation, revocation, audit", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=alex-admin", { jar });
    const created = await req(ctx.origin, "/clients", {
      method: "POST",
      jar,
      body: { name: "ci", analysis: "on", swarm: "on" },
    });
    assert.equal(created.status, 302);
    assert.equal(created.headers.get("location"), "/clients");
    const html = await (await req(ctx.origin, "/clients", { jar })).text();
    const idMatch = html.match(/svc_[A-Za-z0-9_-]+/);
    const secretMatch = html.match(/<pre>([^<]+)<\/pre>/);
    assert.ok(idMatch);
    assert.ok(secretMatch);
    const clientId = idMatch[0];
    const secret = secretMatch[1];
    const raw = readFileSync(storePath(ctx.dataDir), "utf8");
    assert.equal(raw.includes(secret), false);
    const store = loadStore(ctx.dataDir);
    assert.equal(store.serviceClients[clientId].secretHash, hashClientSecret(secret));
    assert.equal(store.serviceClients[clientId].orgId, "acme-partner");

    const tokenRes = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: { grant_type: "client_credentials", client_id: clientId, client_secret: secret, scope: "analysis studio" },
    });
    assert.equal(tokenRes.status, 200);
    const tokens = await tokenRes.json();
    assert.ok(tokens.access_token);
    assert.equal(tokens.refresh_token, undefined);
    const info = await (await req(ctx.origin, "/oauth/userinfo", { headers: { authorization: `Bearer ${tokens.access_token}` } })).json();
    assert.equal(info.org, "acme-partner");
    assert.deepEqual(info.sites, ["analysis"]);
    assert.equal(info.token_type, "client_credentials");

    const basic = Buffer.from(`${clientId}:${secret}`).toString("base64");
    const basicRes = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      headers: { authorization: `Basic ${basic}` },
      body: { grant_type: "client_credentials" },
    });
    assert.equal(basicRes.status, 200);

    const rotated = await req(ctx.origin, "/clients/rotate", { method: "POST", jar, body: { client_id: clientId } });
    assert.equal(rotated.status, 302);
    const rotatedHtml = await (await req(ctx.origin, "/clients", { jar })).text();
    const newSecret = rotatedHtml.match(/<pre>([^<]+)<\/pre>/)[1];
    assert.notEqual(newSecret, secret);
    const oldDenied = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: { grant_type: "client_credentials", client_id: clientId, client_secret: secret },
    });
    assert.equal(oldDenied.status, 401);
    const newOk = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: { grant_type: "client_credentials", client_id: clientId, client_secret: newSecret },
    });
    assert.equal(newOk.status, 200);

    const revoked = await req(ctx.origin, "/clients/revoke", { method: "POST", jar, body: { client_id: clientId } });
    assert.equal(revoked.status, 302);
    const after = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: { grant_type: "client_credentials", client_id: clientId, client_secret: newSecret },
    });
    assert.equal(after.status, 401);

    const audit = loadStore(ctx.dataDir).audit.map((row) => row.action);
    assert.ok(audit.includes("client.create"));
    assert.ok(audit.includes("client.rotate"));
    assert.ok(audit.includes("client.revoke"));
    assert.ok(audit.includes("token.client_credentials"));
  });
});

test("docs cover CLI commands and client credentials; API bearer keys stay on site APIs", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=wyvern8", { jar });
    const page = await req(ctx.origin, "/clients", { jar });
    assert.equal(page.status, 200);
    const docs = await (await req(ctx.origin, "/docs/cli-commands")).text();
    assert.match(docs, /botz login/);
    assert.match(docs, /botz auth token/);
    const ci = await (await req(ctx.origin, "/docs/client-credentials")).text();
    assert.match(ci, /client_credentials/);
    assert.match(ci, /BOTZ_API_KEY/);
    const disco = await (await req(ctx.origin, "/.well-known/openid-configuration")).json();
    assert.ok(disco.grant_types_supported.includes("client_credentials"));
    assert.ok(disco.scopes_supported.includes("swarm"));
  });
});

test("token exchange and refresh cannot widen the original site scope", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=alex-admin", { jar });
    const { verifier, challenge } = pkcePair();
    const redirectUri = `${ctx.origin}/cb`;
    const store = loadStore(ctx.dataDir);
    store.clients.analysis.redirect_uris.push(redirectUri);
    saveStore(ctx.dataDir, store);
    const auth = await req(
      ctx.origin,
      `/oauth/authorize?client_id=analysis&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=st&nonce=nn&scope=analysis`,
      { jar },
    );
    const code = new URL(auth.headers.get("location")).searchParams.get("code");
    const widened = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: "analysis",
        code_verifier: verifier,
        scope: "swarm",
      },
    });
    assert.equal(widened.status, 400);
    assert.equal((await widened.json()).error, "invalid_scope");

    const auth2 = await req(
      ctx.origin,
      `/oauth/authorize?client_id=analysis&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=st&nonce=nn&scope=analysis`,
      { jar },
    );
    const code2 = new URL(auth2.headers.get("location")).searchParams.get("code");
    const issued = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "authorization_code",
        code: code2,
        redirect_uri: redirectUri,
        client_id: "analysis",
        code_verifier: verifier,
      },
    });
    const tokens = await issued.json();
    const refreshWiden = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: { grant_type: "refresh_token", refresh_token: tokens.refresh_token, scope: "swarm" },
    });
    assert.equal(refreshWiden.status, 400);
    assert.equal((await refreshWiden.json()).error, "invalid_scope");
    const refreshKeep = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: { grant_type: "refresh_token", refresh_token: tokens.refresh_token },
    });
    assert.equal(refreshKeep.status, 200);
    const next = await refreshKeep.json();
    const info = await (await req(ctx.origin, "/oauth/userinfo", { headers: { authorization: `Bearer ${next.access_token}` } })).json();
    assert.deepEqual(info.sites, ["analysis"]);
  });
});

test("userinfo intersects token sites with current grants", async () => {
  await withApp({}, async (ctx) => {
    const jar = cookieJar();
    await req(ctx.origin, "/login?demo=alex-admin", { jar });
    const { verifier, challenge } = pkcePair();
    const redirectUri = `${ctx.origin}/cb`;
    const store = loadStore(ctx.dataDir);
    store.clients.analysis.redirect_uris.push(redirectUri);
    saveStore(ctx.dataDir, store);
    const auth = await req(
      ctx.origin,
      `/oauth/authorize?client_id=analysis&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=st&nonce=nn`,
      { jar },
    );
    const code = new URL(auth.headers.get("location")).searchParams.get("code");
    const issued = await req(ctx.origin, "/oauth/token", {
      method: "POST",
      body: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: "analysis",
        code_verifier: verifier,
      },
    });
    const tokens = await issued.json();
    const before = await (await req(ctx.origin, "/oauth/userinfo", { headers: { authorization: `Bearer ${tokens.access_token}` } })).json();
    assert.ok(before.sites.includes("analysis"));
    const next = loadStore(ctx.dataDir);
    next.grants["entra:alex@acme-partner.example:acme-partner"] = { sites: ["mcp"] };
    saveStore(ctx.dataDir, next);
    const after = await (await req(ctx.origin, "/oauth/userinfo", { headers: { authorization: `Bearer ${tokens.access_token}` } })).json();
    assert.equal(after.sites.includes("analysis"), false);
    assert.deepEqual(after.sites, ["mcp"]);
  });
});

test("device login hints stay bound to the matching user code", async () => {
  await withApp({ demo: false, sessionSecret: "test-session-secret-test-session-secret", secretsKey: "22".repeat(32) }, async (ctx) => {
    const first = await (await req(ctx.origin, "/cli/device", {
      method: "POST",
      body: { client_id: "botz-cli", email: "alex@acme-partner.example", org: "acme-partner" },
    })).json();
    await req(ctx.origin, "/cli/device", {
      method: "POST",
      body: { client_id: "botz-cli", email: "other@northwind.example", org: "northwind" },
    });
    const bare = await req(ctx.origin, "/device");
    assert.equal(bare.status, 302);
    const bareLoc = new URL(bare.headers.get("location"), ctx.origin);
    assert.equal(bareLoc.searchParams.get("email"), null);
    assert.equal(bareLoc.searchParams.get("org"), null);

    const matched = await req(ctx.origin, `/device?user_code=${encodeURIComponent(first.user_code)}`);
    assert.equal(matched.status, 302);
    const matchedLoc = new URL(matched.headers.get("location"), ctx.origin);
    assert.equal(matchedLoc.searchParams.get("email"), "alex@acme-partner.example");
    assert.equal(matchedLoc.searchParams.get("org"), "acme-partner");
    assert.equal(first.verification_uri_complete.includes(first.user_code), true);
  });
});

test("unknown bearer API keys are not treated as auth.botz.ai sessions", async () => {
  await withApp({}, async (ctx) => {
    const res = await req(ctx.origin, "/oauth/userinfo", { headers: { authorization: "Bearer bzt_live_example" } });
    assert.equal(res.status, 401);
  });
});
