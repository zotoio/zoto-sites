import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { assertDemoAllowed, githubConfigured, loadConfig } from "./config.mjs";
import {
  decryptSecret,
  encryptSecret,
  loadOrCreateJwtKey,
  pkceChallengeS256,
  publicJwk,
  randomToken,
  sha256,
  signJwt,
  verifyJwt,
} from "./crypto.mjs";
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  TENANT_COOKIE,
  clearCookie,
  cookieHeader,
  issueSessionCookie,
  issueStateCookie,
  issueTenantCookie,
  readSessionCookie,
  readStateCookie,
  readTenantCookie,
} from "./cookies.mjs";
import { activeProviderFor, discoverTenant, publicDiscovery } from "./discovery.mjs";
import { boundScope, narrowSites, scopesSupported } from "./scopes.mjs";
import {
  authenticateServiceClient,
  createServiceClient,
  revokeServiceClient,
  rotateServiceClient,
  serviceClientSites,
} from "./service-clients.mjs";
import {
  allowedCliRedirect,
  clientRedirectOk,
  cookiesOf,
  parseBody,
  readBody,
  redirect,
  send,
} from "./http-util.mjs";
import {
  consumeCode,
  issueAuthCode,
  issueServiceToken,
  issueTokens,
  logAudit,
  openSession,
  publicUser,
  sessionUser,
  tokenProfile,
  upsertUserFromClaims,
} from "./identity.mjs";
import { mapRoles } from "./mapping.mjs";
import {
  renderAccess,
  renderAudit,
  renderClients,
  renderDashboard,
  renderDevice,
  renderDocs,
  renderError,
  renderIam,
  renderIdentity,
  renderSignIn,
  renderWizard,
} from "./pages.mjs";
import { canConfigureProvider, grantedSites, isOrgAdmin, isSuperadmin, providerAllowed } from "./policy.mjs";
import { exchangeGitHub, githubAuthorizeUrl } from "./providers/github.mjs";
import { entraAuthorizeUrl, exchangeEntra, loadOidcDiscovery } from "./providers/entra.mjs";
import { exchangeOidc, oidcAuthorizeUrl } from "./providers/oidc.mjs";
import { seedDemo, seedPlatform } from "./seed.mjs";
import { loadStore, prune, saveStore, withStoreLock } from "./store.mjs";

const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));
const REPO_SCREENSHOT_DIR = fileURLToPath(new URL("../../../docs/screenshots/auth", import.meta.url));
const MIME = { ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg" };

export function createAuthApp(overrides = {}) {
  const cfg = loadConfig(overrides);
  assertDemoAllowed(cfg);
  if (!cfg.sessionSecret || cfg.sessionSecret.length < 16) {
    if (!cfg.demo) throw new Error("AUTH_SESSION_SECRET is required");
    cfg.sessionSecret = cfg.sessionSecret || "demo-session-secret-demo-session-secret";
  }
  if (!cfg.secretsKey) {
    if (!cfg.demo) throw new Error("AUTH_SECRETS_KEY is required");
    cfg.secretsKey = "11".repeat(32);
  }
  const jwtKey = loadOrCreateJwtKey(cfg);
  const fetchImpl = overrides.fetchImpl || fetch;
  const clientFlash = new Map();

  function storeNow() {
    const store = loadStore(cfg.dataDir);
    prune(store);
    seedPlatform(store);
    if (cfg.demo) seedDemo(store, cfg);
    saveStore(cfg.dataDir, store);
    return store;
  }

  function current(req, store) {
    const cookies = cookiesOf(req);
    const sealed = readSessionCookie(cfg, cookies[SESSION_COOKIE]);
    return sessionUser(store, sealed);
  }

  function setSessionHeaders(userSession, tenantId) {
    return {
      "Set-Cookie": [
        cookieHeader(SESSION_COOKIE, issueSessionCookie(cfg, userSession), cfg, { maxAge: cfg.sessionTtlMs / 1000 }),
        cookieHeader(TENANT_COOKIE, issueTenantCookie(cfg, tenantId), cfg, { maxAge: cfg.sessionTtlMs / 1000 }),
      ],
    };
  }

  function html(res, status, body, extra = {}) {
    send(res, status, body, extra);
  }

  async function startProvider(req, res, store, { tenant, provider, flow }) {
    if (!providerAllowed(tenant, provider) && provider !== "github") {
      return html(res, 403, renderError("That provider is not allowed for this organisation."));
    }
    const state = randomToken(16);
    const nonce = randomToken(16);
    const verifier = randomToken(32);
    const challenge = pkceChallengeS256(verifier);
    const redirectUri = provider === "github" ? `${cfg.publicOrigin}/sso/github/callback` : `${cfg.publicOrigin}/sso/oidc/callback`;
    store.oauthStates[state] = {
      state,
      nonce,
      verifier,
      tenantId: tenant.id,
      provider,
      flow,
      exp: Date.now() + 10 * 60 * 1000,
    };
    saveStore(cfg.dataDir, store);
    const cookie = cookieHeader(STATE_COOKIE, issueStateCookie(cfg, { state, nonce, verifier, tenantId: tenant.id, provider, exp: Date.now() + 600000 }), cfg, { maxAge: 600, domain: false });

    if (provider === "github") {
      if (!githubConfigured(cfg) && !cfg.demo) {
        return html(res, 503, renderError("GitHub sign-in is not configured."));
      }
      if (cfg.demo && !githubConfigured(cfg)) {
        return redirect(res, `/sso/github/callback?code=demo&state=${state}`, { "Set-Cookie": cookie });
      }
      return redirect(res, githubAuthorizeUrl(cfg, { state, challenge, nonce, redirectUri }), { "Set-Cookie": cookie });
    }

    const providerCfg = decryptedProvider(store, tenant, provider, { draft: Boolean(flow?.test) });
    if (!providerCfg) return html(res, 400, renderError("Provider credentials are not configured."));
    if (cfg.demo && overrides.mockProviders !== false) {
      return redirect(res, `/sso/oidc/callback?code=demo-${provider}&state=${state}`, { "Set-Cookie": cookie });
    }
    let url;
    if (provider === "entra") url = entraAuthorizeUrl(cfg, providerCfg, { state, nonce, challenge, redirectUri });
    else url = await oidcAuthorizeUrl(providerCfg, { state, nonce, challenge, redirectUri, fetchImpl });
    if (!url) return html(res, 400, renderError("Could not load the provider discovery document."));
    return redirect(res, url, { "Set-Cookie": cookie });
  }

  function decryptedProvider(store, tenant, provider, { draft = false } = {}) {
    if (draft) {
      const wiz = store.wizard?.[tenant.id] || {};
      if (!wiz.clientId || !wiz.clientSecretEnc) return null;
      return {
        tenantId: wiz.tenantId,
        issuer: wiz.tenantId,
        clientId: wiz.clientId,
        clientSecret: decryptSecret(cfg.secretsKey, wiz.clientSecretEnc),
        discovery: wiz.discovery,
      };
    }
    const row = tenant.providers?.[provider];
    if (!row?.clientId || !row.clientSecretEnc) return null;
    return { ...row, clientSecret: decryptSecret(cfg.secretsKey, row.clientSecretEnc) };
  }

  async function finishProvider(req, res, store, url, providerHint) {
    const cookies = cookiesOf(req);
    const cookieState = readStateCookie(cfg, cookies[STATE_COOKIE]);
    const state = url.searchParams.get("state") || "";
    const code = url.searchParams.get("code") || "";
    const saved = store.oauthStates[state];
    if (!cookieState || !saved || cookieState.state !== state || saved.state !== state) {
      return html(res, 400, renderError("State mismatch. Start sign-in again."));
    }
    if (cookieState.nonce !== saved.nonce) {
      return html(res, 400, renderError("Nonce mismatch. Start sign-in again."));
    }
    delete store.oauthStates[state];
    const tenant = store.tenants[saved.tenantId];
    if (!tenant) return html(res, 400, renderError("Unknown tenant."));
    const provider = saved.provider || providerHint;
    let claims = null;
    const redirectUri = provider === "github" ? `${cfg.publicOrigin}/sso/github/callback` : `${cfg.publicOrigin}/sso/oidc/callback`;

    if (cfg.demo && (code === "demo" || String(code).startsWith("demo-"))) {
      claims = demoClaims(provider, tenant);
    } else if (provider === "github") {
      claims = await exchangeGitHub(cfg, { code, verifier: saved.verifier, redirectUri, fetchImpl });
    } else if (provider === "entra") {
      const p = decryptedProvider(store, tenant, "entra", { draft: Boolean(saved.flow?.test) });
      claims = p && (await exchangeEntra(cfg, p, { code, verifier: saved.verifier, redirectUri, nonce: saved.nonce, fetchImpl }));
    } else {
      const p = decryptedProvider(store, tenant, "oidc", { draft: Boolean(saved.flow?.test) });
      claims = p && (await exchangeOidc(p, { code, verifier: saved.verifier, redirectUri, nonce: saved.nonce, fetchImpl }));
    }
    if (!claims) {
      saveStore(cfg.dataDir, store);
      return html(res, 401, renderError("The identity provider did not return a verified account."));
    }

    if (saved.flow?.test) {
      const mapped = mapRoles(claims, tenant.mapping);
      const wiz = store.wizard?.[tenant.id] || {};
      tenant.lastTest = {
        ok: true,
        at: new Date().toISOString(),
        email: claims.email,
        groups: claims.groups,
        roles: `${mapped.orgRole} · ${JSON.stringify(mapped.projects)}`,
        draft: {
          provider: wiz.provider || provider,
          tenantId: wiz.tenantId || "",
          clientId: wiz.clientId || "",
          clientSecretEnc: wiz.clientSecretEnc || "",
        },
      };
      logAudit(store, claims.login, tenant.id, "provider.test", { ok: true });
      saveStore(cfg.dataDir, store);
      return redirect(res, "/identity/wizard?step=5", { "Set-Cookie": clearCookie(STATE_COOKIE, cfg, false) });
    }

    const user = upsertUserFromClaims(cfg, store, claims, tenant);
    const session = openSession(cfg, store, user, tenant);
    logAudit(store, user.login, tenant.id, "signin", { provider });
    saveStore(cfg.dataDir, store);
    const headers = setSessionHeaders(session, tenant.id);
    headers["Set-Cookie"] = [].concat(headers["Set-Cookie"], clearCookie(STATE_COOKIE, cfg, false));

    if (saved.flow?.cli) {
      const flow = saved.flow.cli;
      if (!allowedCliRedirect(flow.redirectUri)) {
        saveStore(cfg.dataDir, store);
        return html(res, 400, renderError("redirect_uri not allowed"));
      }
      const authCode = issueAuthCode(store, cfg, {
        clientId: flow.clientId,
        redirectUri: flow.redirectUri,
        challenge: flow.challenge,
        nonce: flow.nonce,
        userId: user.id,
        tenantId: tenant.id,
        scope: flow.scope || "",
      });
      saveStore(cfg.dataDir, store);
      const next = new URL(flow.redirectUri);
      next.searchParams.set("code", authCode);
      if (flow.state) next.searchParams.set("state", flow.state);
      return redirect(res, next.toString(), headers);
    }
    if (saved.flow?.oidc) {
      const flow = saved.flow.oidc;
      if (!clientRedirectOk(store, flow.clientId, flow.redirectUri)) {
        saveStore(cfg.dataDir, store);
        return html(res, 400, renderError("redirect_uri not allowed"));
      }
      const sites = grantedSites(store, user, tenant.id);
      if (flow.site && !sites.includes(flow.site) && !isSuperadmin(cfg, user)) {
        return redirect(res, "/access-requests", headers);
      }
      const authCode = issueAuthCode(store, cfg, {
        clientId: flow.clientId,
        redirectUri: flow.redirectUri,
        challenge: flow.challenge,
        nonce: flow.nonce,
        userId: user.id,
        tenantId: tenant.id,
        scope: flow.scope || "",
      });
      saveStore(cfg.dataDir, store);
      const next = new URL(flow.redirectUri);
      next.searchParams.set("code", authCode);
      if (flow.state) next.searchParams.set("state", flow.state);
      return redirect(res, next.toString(), headers);
    }
    if (saved.flow?.next && safeNextPath(saved.flow.next)) {
      return redirect(res, saved.flow.next, headers);
    }
    return redirect(res, "/dashboard", headers);
  }

  function demoClaims(provider, tenant) {
    if (provider === "entra" || tenant.id === "acme-partner") {
      return {
        provider: "entra",
        subject: "alex@acme-partner.example",
        login: "alex-admin",
        display: "alex-admin",
        email: "alex@acme-partner.example",
        domain: "acme-partner.example",
        groups: ["Botz-Org-Admins", "Botz-Eval-Editors", "Botz-Viewers"],
        teams: [],
      };
    }
    return {
      provider: "github",
      subject: "wyvern8",
      login: "wyvern8",
      display: "wyvern8",
      email: "andrew@zoto.io",
      domain: "zoto.io",
      groups: [],
      teams: ["zotoio/botz-admins"],
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, cfg.publicOrigin);
    const store = storeNow();
    const ctxUser = current(req, store);

    if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/api/health")) {
      return send(res, 200, { ok: true, service: "auth.botz.ai" });
    }
    if (req.method === "GET" && url.pathname === "/favicon.ico") {
      return send(res, 204, "", { "Content-Type": "image/x-icon" });
    }

    if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
      return serveStatic(res, url.pathname);
    }
    if (req.method === "GET" && url.pathname.startsWith("/docs/screenshots/")) {
      return serveScreenshot(res, url.pathname);
    }

    if (req.method === "GET" && (url.pathname === "/.well-known/openid-configuration" || url.pathname === "/oauth/.well-known/openid-configuration")) {
      return send(res, 200, {
        issuer: cfg.publicOrigin,
        authorization_endpoint: `${cfg.publicOrigin}/oauth/authorize`,
        token_endpoint: `${cfg.publicOrigin}/oauth/token`,
        userinfo_endpoint: `${cfg.publicOrigin}/oauth/userinfo`,
        jwks_uri: `${cfg.publicOrigin}/jwks.json`,
        introspection_endpoint: `${cfg.publicOrigin}/oauth/introspect`,
        end_session_endpoint: `${cfg.publicOrigin}/sso/logout`,
        revocation_endpoint: `${cfg.publicOrigin}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token", "client_credentials", "urn:ietf:params:oauth:grant-type:device_code"],
        scopes_supported: scopesSupported(),
        token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
      });
    }
    if (req.method === "GET" && (url.pathname === "/jwks.json" || url.pathname === "/.well-known/jwks.json")) {
      return send(res, 200, { keys: [publicJwk(jwtKey)] });
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/login")) {
      const email = url.searchParams.get("email") || "";
      const org = url.searchParams.get("org") || "";
      const demoUser = url.searchParams.get("demo");
      if (cfg.demo && demoUser) {
        return demoLogin(res, store, demoUser, Object.fromEntries(url.searchParams.entries()));
      }
      const request = Object.fromEntries(url.searchParams.entries());
      const flowError = loginFlowError(store, request);
      if (flowError) return send(res, 400, { error: "invalid_request", error_description: flowError });
      const discovery = discoverTenant(store, { email, org });
      const visible = email || org ? publicDiscovery(store, { email, org }) : { matched: false, tenant: null, provider: "github" };
      if (url.searchParams.get("lookup") && !url.searchParams.get("continue") && !url.searchParams.get("provider")) {
        return html(res, 200, renderSignIn({
          discovery: visible,
          email,
          org,
          request,
          demo: cfg.demo,
          githubReady: githubConfigured(cfg),
          error: url.searchParams.get("error"),
        }));
      }
      if ((url.searchParams.get("continue") || url.searchParams.get("provider")) && discovery.tenant) {
        const provider = url.searchParams.get("provider") || (visible.matched ? activeProviderFor(discovery.tenant) : "github");
        return startProvider(req, res, store, {
          tenant: discovery.tenant,
          provider,
          flow: loginFlowFromRequest(request),
        });
      }
      return html(res, 200, renderSignIn({
        discovery: visible,
        email,
        org,
        request,
        demo: cfg.demo,
        githubReady: githubConfigured(cfg),
        error: url.searchParams.get("error"),
      }));
    }

    if (req.method === "GET" && url.pathname === "/sso/github/callback") {
      return finishProvider(req, res, store, url, "github");
    }
    if (req.method === "GET" && url.pathname === "/sso/oidc/callback") {
      return finishProvider(req, res, store, url, "entra");
    }

    if ((req.method === "GET" || req.method === "POST") && (url.pathname === "/sso/logout" || url.pathname === "/oauth/logout")) {
      if (ctxUser) {
        delete store.sessions[ctxUser.session.sid];
        logAudit(store, ctxUser.user.login, ctxUser.tenantId, "logout");
        saveStore(cfg.dataDir, store);
      }
      return redirect(res, "/login", {
        "Set-Cookie": [clearCookie(SESSION_COOKIE, cfg), clearCookie(TENANT_COOKIE, cfg)],
      });
    }

    if (req.method === "GET" && url.pathname === "/oauth/authorize") {
      const q = Object.fromEntries(url.searchParams.entries());
      if (q.code_challenge_method !== "S256" || !q.code_challenge) {
        return send(res, 400, { error: "invalid_request", error_description: "PKCE S256 required" });
      }
      if (!q.state || !q.nonce) {
        return send(res, 400, { error: "invalid_request", error_description: "state and nonce required" });
      }
      if (!clientRedirectOk(store, q.client_id, q.redirect_uri)) {
        return send(res, 400, { error: "invalid_request", error_description: "redirect_uri not allowed" });
      }
      if (ctxUser) {
        const site = q.client_id;
        const sites = grantedSites(store, ctxUser.user, ctxUser.tenantId);
        if (site && store.clients[site] && !sites.includes(site) && !isSuperadmin(cfg, ctxUser.user)) {
          return redirect(res, "/access-requests");
        }
        const code = issueAuthCode(store, cfg, {
          clientId: q.client_id,
          redirectUri: q.redirect_uri,
          challenge: q.code_challenge,
          nonce: q.nonce,
          userId: ctxUser.user.id,
          tenantId: ctxUser.tenantId,
          scope: q.scope || "",
        });
        saveStore(cfg.dataDir, store);
        const next = new URL(q.redirect_uri);
        next.searchParams.set("code", code);
        next.searchParams.set("state", q.state);
        return redirect(res, next.toString());
      }
      const login = new URL("/login", cfg.publicOrigin);
      for (const [k, v] of Object.entries(q)) login.searchParams.set(k, v);
      return redirect(res, login.pathname + login.search);
    }

    if (req.method === "GET" && url.pathname === "/cli/authorize") {
      const q = Object.fromEntries(url.searchParams.entries());
      if (!allowedCliRedirect(q.redirect_uri)) return send(res, 400, { error: "invalid_redirect_uri" });
      if (q.code_challenge_method !== "S256" || !q.code_challenge || !q.state || !q.nonce) {
        return send(res, 400, { error: "invalid_request", error_description: "PKCE S256, state and nonce required" });
      }
      if (ctxUser) {
        const code = issueAuthCode(store, cfg, {
          clientId: q.client_id || "botz-cli",
          redirectUri: q.redirect_uri,
          challenge: q.code_challenge,
          nonce: q.nonce,
          userId: ctxUser.user.id,
          tenantId: ctxUser.tenantId,
          scope: q.scope || "",
        });
        saveStore(cfg.dataDir, store);
        const next = new URL(q.redirect_uri);
        next.searchParams.set("code", code);
        next.searchParams.set("state", q.state);
        return redirect(res, next.toString());
      }
      if (q.email || q.org) {
        const visible = publicDiscovery(store, { email: q.email, org: q.org });
        const discovery = discoverTenant(store, { email: q.email, org: q.org });
        const provider = visible.matched ? activeProviderFor(discovery.tenant) : "github";
        return startProvider(req, res, store, {
          tenant: discovery.tenant || Object.values(store.tenants)[0],
          provider,
          flow: { cli: cliFlowFromQuery(q) },
        });
      }
      const login = new URL("/login", cfg.publicOrigin);
      for (const [k, v] of Object.entries(q)) login.searchParams.set(k, v);
      return redirect(res, login.pathname + login.search);
    }

    if (req.method === "POST" && url.pathname === "/oauth/token") {
      const body = parseBody(req, await readBody(req));
      return tokenEndpoint(req, res, store, body);
    }
    if (req.method === "POST" && url.pathname === "/cli/device") {
      const body = parseBody(req, await readBody(req));
      const device = randomToken(24);
      const userCode = `${randomToken(2).slice(0, 4)}-${randomToken(2).slice(0, 4)}`.toUpperCase();
      store.device[sha256(device)] = {
        device,
        userCode,
        clientId: body.client_id || "botz-cli",
        org: body.org || "",
        email: body.email || "",
        scope: body.scope || "",
        status: "pending",
        interval: cfg.deviceIntervalSec,
        exp: Date.now() + cfg.deviceTtlMs,
      };
      saveStore(cfg.dataDir, store);
      return send(res, 200, {
        device_code: device,
        user_code: userCode,
        verification_uri: `${cfg.publicOrigin}/device`,
        verification_uri_complete: `${cfg.publicOrigin}/device?user_code=${encodeURIComponent(userCode)}`,
        expires_in: Math.floor(cfg.deviceTtlMs / 1000),
        interval: cfg.deviceIntervalSec,
      });
    }

    if (req.method === "GET" && url.pathname === "/oauth/userinfo") {
      const token = bearer(req);
      const row = store.access[sha256(token)];
      if (!row || row.exp < Date.now()) return send(res, 401, { error: "invalid_token" });
      const profile = tokenProfile(cfg, store, row);
      if (!profile) return send(res, 401, { error: "invalid_token" });
      return send(res, 200, profile);
    }
    if (req.method === "POST" && url.pathname === "/oauth/introspect") {
      const body = parseBody(req, await readBody(req));
      const token = body.token || "";
      const jwt = verifyJwt(jwtKey, token);
      if (jwt) return send(res, 200, { active: true, ...jwt });
      const row = store.access[sha256(token)];
      if (!row || row.exp < Date.now()) return send(res, 200, { active: false });
      const profile = tokenProfile(cfg, store, row);
      if (!profile) return send(res, 200, { active: false });
      return send(res, 200, { active: true, ...profile });
    }
    if (req.method === "POST" && url.pathname === "/oauth/revoke") {
      const body = parseBody(req, await readBody(req));
      delete store.access[sha256(body.token || "")];
      delete store.refresh[sha256(body.token || "")];
      saveStore(cfg.dataDir, store);
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/oauth/session") {
      if (!ctxUser) return send(res, 401, { active: false });
      const tenantCookie = readTenantCookie(cfg, cookiesOf(req)[TENANT_COOKIE]);
      if (tenantCookie && tenantCookie.tenantId !== ctxUser.tenantId) {
        return send(res, 403, { error: "cross_tenant_denied" });
      }
      return send(res, 200, { active: true, ...publicUser(cfg, store, ctxUser.user, ctxUser.tenantId) });
    }

    // Authenticated UI
    const needsAuth = ["/dashboard", "/iam", "/identity", "/access-requests", "/audit", "/device", "/clients"].some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`));
    if (needsAuth && !ctxUser) {
      const login = new URL("/login", cfg.publicOrigin);
      const next = `${url.pathname}${url.search}`;
      if (safeNextPath(next)) login.searchParams.set("next", next);
      const userCode = String(url.searchParams.get("user_code") || "").toUpperCase();
      const pendingDevice = userCode
        ? Object.values(store.device || {}).find((row) => row.userCode === userCode && row.status === "pending" && row.exp >= Date.now())
        : null;
      if (url.pathname === "/device" && pendingDevice) {
        if (pendingDevice.org) login.searchParams.set("org", pendingDevice.org);
        if (pendingDevice.email) login.searchParams.set("email", pendingDevice.email);
      }
      return redirect(res, login.pathname + login.search);
    }

    const pageCtx = ctxUser
      ? { cfg, store, user: ctxUser.user, tenantId: url.searchParams.get("org") && isSuperadmin(cfg, ctxUser.user) ? url.searchParams.get("org") : ctxUser.tenantId, demo: cfg.demo }
      : { cfg, store, demo: cfg.demo };

    if (req.method === "GET" && url.pathname === "/dashboard") return html(res, 200, renderDashboard(pageCtx));
    if (req.method === "GET" && url.pathname === "/iam") {
      if (!isSuperadmin(cfg, ctxUser.user)) return html(res, 403, renderError("Superadmin only", pageCtx));
      return html(res, 200, renderIam(pageCtx));
    }
    if (req.method === "POST" && url.pathname === "/iam/policy") {
      if (!isSuperadmin(cfg, ctxUser.user)) return html(res, 403, renderError("Superadmin only", pageCtx));
      const body = parseBody(req, await readBody(req));
      const tenant = store.tenants[body.tenant];
      if (!tenant) return html(res, 404, renderError("Unknown tenant", pageCtx));
      const allowed = ["github", "entra", "oidc"].filter((p) => body[p]);
      if (!allowed.includes("github")) allowed.unshift("github");
      tenant.policy = { allowedProviders: allowed, orgAdminMayConfigure: Boolean(body.orgAdminMayConfigure) };
      if (!allowed.includes(tenant.activeProvider)) tenant.activeProvider = "github";
      logAudit(store, ctxUser.user.login, tenant.id, "policy.update", tenant.policy);
      saveStore(cfg.dataDir, store);
      return redirect(res, "/iam");
    }
    if (req.method === "GET" && url.pathname === "/identity") {
      const tenant = store.tenants[pageCtx.tenantId];
      if (!canConfigureProvider(cfg, store, ctxUser.user, tenant) && !isSuperadmin(cfg, ctxUser.user)) {
        return html(res, 403, renderError("Org admin or superadmin only", pageCtx));
      }
      if (pageCtx.tenantId !== ctxUser.tenantId && !isSuperadmin(cfg, ctxUser.user)) {
        return html(res, 403, renderError("Cross-tenant access denied", pageCtx));
      }
      return html(res, 200, renderIdentity(pageCtx));
    }
    if (req.method === "GET" && url.pathname === "/identity/wizard") {
      const tenant = store.tenants[pageCtx.tenantId];
      if (!canConfigureProvider(cfg, store, ctxUser.user, tenant)) return html(res, 403, renderError("Provider configuration is locked", pageCtx));
      const step = Math.min(6, Math.max(1, Number(url.searchParams.get("step") || 1)));
      return html(res, 200, renderWizard(pageCtx, step));
    }
    if (req.method === "POST" && url.pathname === "/identity/wizard") {
      return wizardPost(req, res, store, ctxUser, pageCtx);
    }
    if (req.method === "POST" && url.pathname === "/identity/rollback") {
      const tenant = store.tenants[ctxUser.tenantId];
      if (!canConfigureProvider(cfg, store, ctxUser.user, tenant)) return html(res, 403, renderError("Locked", pageCtx));
      tenant.activeProvider = "github";
      logAudit(store, ctxUser.user.login, tenant.id, "provider.rollback");
      saveStore(cfg.dataDir, store);
      return redirect(res, "/identity");
    }
    if (req.method === "GET" && url.pathname === "/access-requests") return html(res, 200, renderAccess(pageCtx));
    if (req.method === "POST" && url.pathname === "/access-requests") {
      const body = parseBody(req, await readBody(req));
      store.accessRequests.unshift({
        id: randomToken(6),
        userId: ctxUser.user.id,
        login: ctxUser.user.login,
        email: ctxUser.user.email,
        orgId: ctxUser.tenantId,
        sites: ["analysis", "mcp", "swarm", "studio"].filter((s) => body[s]),
        status: "pending",
        note: body.note || "",
        createdAt: new Date().toISOString(),
      });
      logAudit(store, ctxUser.user.login, ctxUser.tenantId, "access.request");
      saveStore(cfg.dataDir, store);
      return redirect(res, "/access-requests");
    }
    if (req.method === "POST" && url.pathname === "/access-requests/decide") {
      if (!isSuperadmin(cfg, ctxUser.user)) return html(res, 403, renderError("Superadmin only", pageCtx));
      const body = parseBody(req, await readBody(req));
      const row = store.accessRequests.find((r) => r.id === body.id);
      if (!row) return html(res, 404, renderError("Unknown request", pageCtx));
      row.status = body.decision === "approve" ? "approved" : "denied";
      if (row.status === "approved") {
        const sites = ["analysis", "mcp", "swarm", "studio"].filter((s) => body[s]);
        store.grants[`${row.userId}:${row.orgId}`] = { sites };
        row.sites = sites;
      }
      logAudit(store, ctxUser.user.login, row.orgId, `access.${row.status}`, { userId: row.userId, sites: row.sites });
      saveStore(cfg.dataDir, store);
      return redirect(res, "/access-requests");
    }
    if (req.method === "GET" && url.pathname === "/clients") {
      if (!isOrgAdmin(store, ctxUser.user, ctxUser.tenantId) && !isSuperadmin(cfg, ctxUser.user)) {
        return html(res, 403, renderError("Org admin only", pageCtx));
      }
      const flash = clientFlash.get(ctxUser.session.sid);
      if (flash) clientFlash.delete(ctxUser.session.sid);
      return html(res, 200, renderClients(pageCtx, flash || {}));
    }
    if (req.method === "POST" && url.pathname === "/clients") {
      if (!isOrgAdmin(store, ctxUser.user, ctxUser.tenantId) && !isSuperadmin(cfg, ctxUser.user)) {
        return html(res, 403, renderError("Org admin only", pageCtx));
      }
      const body = parseBody(req, await readBody(req));
      const created = createServiceClient(store, {
        orgId: ctxUser.tenantId,
        name: body.name,
        sites: ["analysis", "mcp", "swarm", "studio"].filter((site) => body[site]),
        createdBy: ctxUser.user.login,
      });
      logAudit(store, ctxUser.user.login, ctxUser.tenantId, "client.create", {
        clientId: created.client.clientId,
        sites: created.client.sites,
      });
      saveStore(cfg.dataDir, store);
      clientFlash.set(ctxUser.session.sid, { createdSecret: created.secret, createdId: created.client.clientId });
      return redirect(res, "/clients");
    }
    if (req.method === "POST" && url.pathname === "/clients/rotate") {
      if (!isOrgAdmin(store, ctxUser.user, ctxUser.tenantId) && !isSuperadmin(cfg, ctxUser.user)) {
        return html(res, 403, renderError("Org admin only", pageCtx));
      }
      const body = parseBody(req, await readBody(req));
      const client = store.serviceClients[body.client_id];
      if (!client || client.orgId !== ctxUser.tenantId) return html(res, 404, renderError("Unknown client", pageCtx));
      const rotated = rotateServiceClient(store, client.clientId);
      if (!rotated) return html(res, 400, renderError("Client is revoked", pageCtx));
      logAudit(store, ctxUser.user.login, ctxUser.tenantId, "client.rotate", { clientId: client.clientId });
      saveStore(cfg.dataDir, store);
      clientFlash.set(ctxUser.session.sid, { createdSecret: rotated.secret, createdId: client.clientId, rotated: true });
      return redirect(res, "/clients");
    }
    if (req.method === "POST" && url.pathname === "/clients/revoke") {
      if (!isOrgAdmin(store, ctxUser.user, ctxUser.tenantId) && !isSuperadmin(cfg, ctxUser.user)) {
        return html(res, 403, renderError("Org admin only", pageCtx));
      }
      const body = parseBody(req, await readBody(req));
      const client = store.serviceClients[body.client_id];
      if (!client || client.orgId !== ctxUser.tenantId) return html(res, 404, renderError("Unknown client", pageCtx));
      revokeServiceClient(store, client.clientId);
      logAudit(store, ctxUser.user.login, ctxUser.tenantId, "client.revoke", { clientId: client.clientId });
      saveStore(cfg.dataDir, store);
      return redirect(res, "/clients");
    }
    if (req.method === "GET" && url.pathname === "/audit") return html(res, 200, renderAudit(pageCtx));
    if (req.method === "GET" && url.pathname === "/device") return html(res, 200, renderDevice(pageCtx));
    if (req.method === "POST" && url.pathname === "/device") {
      const body = parseBody(req, await readBody(req));
      const code = String(body.user_code || "").toUpperCase();
      const row = Object.values(store.device).find((d) => d.userCode === code);
      if (!row || row.exp < Date.now()) return html(res, 400, renderDevice(pageCtx, { error: "Code expired or unknown" }));
      row.status = "approved";
      row.userId = ctxUser.user.id;
      row.tenantId = ctxUser.tenantId;
      logAudit(store, ctxUser.user.login, ctxUser.tenantId, "cli.device.approve");
      saveStore(cfg.dataDir, store);
      return html(res, 200, renderDevice(pageCtx, { approved: true }));
    }
    if (req.method === "GET" && (url.pathname === "/docs" || url.pathname.startsWith("/docs/"))) {
      const slug = url.pathname === "/docs" ? "" : url.pathname.slice("/docs/".length);
      return html(res, 200, renderDocs(pageCtx, slug));
    }

    if (req.method === "GET" && url.pathname === "/api/discover") {
      const discovery = publicDiscovery(store, { email: url.searchParams.get("email"), org: url.searchParams.get("org") });
      return send(res, 200, {
        tenant: discovery.tenant,
        provider: discovery.provider,
        reason: discovery.reason,
      });
    }

    return send(res, 404, { error: "not_found" });
  }

  function demoLogin(res, store, who, request = {}) {
    const user = Object.values(store.users).find((u) => u.login === who);
    if (!user) return send(res, 404, { error: "unknown_demo_user" });
    const tenant = store.tenants[user.orgId];
    const session = openSession(cfg, store, user, tenant);
    logAudit(store, user.login, tenant.id, "signin.demo");
    saveStore(cfg.dataDir, store);
    const headers = setSessionHeaders(session, tenant.id);
    const flow = loginFlowFromRequest(request);
    if (flow.cli?.redirectUri && allowedCliRedirect(flow.cli.redirectUri)) {
      const authCode = issueAuthCode(store, cfg, {
        clientId: flow.cli.clientId,
        redirectUri: flow.cli.redirectUri,
        challenge: flow.cli.challenge,
        nonce: flow.cli.nonce,
        userId: user.id,
        tenantId: tenant.id,
        scope: flow.cli.scope || "",
      });
      saveStore(cfg.dataDir, store);
      const next = new URL(flow.cli.redirectUri);
      next.searchParams.set("code", authCode);
      if (flow.cli.state) next.searchParams.set("state", flow.cli.state);
      return redirect(res, next.toString(), headers);
    }
    if (flow.next && safeNextPath(flow.next)) return redirect(res, flow.next, headers);
    return redirect(res, "/dashboard", headers);
  }

  function tokenEndpoint(req, res, store, body) {
    if (body.grant_type === "authorization_code") {
      const row = consumeCode(store, body.code);
      if (!row) {
        saveStore(cfg.dataDir, store);
        return send(res, 400, { error: "invalid_grant" });
      }
      if (row.clientId !== body.client_id || row.redirectUri !== body.redirect_uri) {
        saveStore(cfg.dataDir, store);
        return send(res, 400, { error: "invalid_grant" });
      }
      if (pkceChallengeS256(String(body.code_verifier || "")) !== row.challenge) {
        saveStore(cfg.dataDir, store);
        return send(res, 400, { error: "invalid_grant" });
      }
      const user = store.users[row.userId];
      const scope = boundScope(row.scope || "", body.scope || "");
      if (scope === null) {
        saveStore(cfg.dataDir, store);
        return send(res, 400, { error: "invalid_scope" });
      }
      const tokens = issueTokens(cfg, store, {
        user,
        tenantId: row.tenantId,
        clientId: row.clientId,
        nonce: row.nonce,
        sites: narrowSites(grantedSites(store, user, row.tenantId), scope),
        roles: store.memberships[`${user.id}:${row.tenantId}`],
        scope,
      });
      const now = Math.floor(Date.now() / 1000);
      const idToken = signJwt(jwtKey, {
        iss: cfg.publicOrigin,
        sub: user.id,
        aud: row.clientId,
        exp: now + 3600,
        iat: now,
        nonce: row.nonce,
        email: user.email,
        org: row.tenantId,
      });
      logAudit(store, user.login, row.tenantId, "token.issue", { clientId: row.clientId });
      saveStore(cfg.dataDir, store);
      return send(res, 200, {
        access_token: tokens.access,
        refresh_token: tokens.refresh,
        id_token: idToken,
        token_type: "Bearer",
        expires_in: 3600,
        scope: scope || undefined,
      });
    }
    if (body.grant_type === "refresh_token") {
      const key = sha256(String(body.refresh_token || ""));
      const row = store.refresh[key];
      if (!row || row.exp < Date.now()) {
        delete store.refresh[key];
        saveStore(cfg.dataDir, store);
        return send(res, 400, { error: "invalid_grant" });
      }
      const scope = boundScope(row.scope || "", body.scope || "");
      if (scope === null) {
        saveStore(cfg.dataDir, store);
        return send(res, 400, { error: "invalid_scope" });
      }
      delete store.refresh[key];
      const user = store.users[row.userId];
      const tokens = issueTokens(cfg, store, {
        user,
        tenantId: row.tenantId,
        clientId: row.clientId,
        sites: narrowSites(grantedSites(store, user, row.tenantId), scope),
        scope,
      });
      saveStore(cfg.dataDir, store);
      return send(res, 200, { access_token: tokens.access, refresh_token: tokens.refresh, token_type: "Bearer", expires_in: 3600, scope: scope || undefined });
    }
    if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
      const row = store.device[sha256(String(body.device_code || ""))];
      if (!row) return send(res, 400, { error: "invalid_grant" });
      if (row.exp < Date.now()) return send(res, 400, { error: "expired_token" });
      if (row.status !== "approved") return send(res, 400, { error: "authorization_pending" });
      const user = store.users[row.userId];
      const scope = row.scope || "";
      const tokens = issueTokens(cfg, store, {
        user,
        tenantId: row.tenantId,
        clientId: row.clientId,
        sites: narrowSites(grantedSites(store, user, row.tenantId), scope),
        scope,
      });
      delete store.device[sha256(body.device_code)];
      logAudit(store, user.login, row.tenantId, "cli.device.token");
      saveStore(cfg.dataDir, store);
      return send(res, 200, { access_token: tokens.access, refresh_token: tokens.refresh, token_type: "Bearer", expires_in: 3600, scope: scope || undefined });
    }
    if (body.grant_type === "client_credentials") {
      const creds = clientCredentialsFrom(req, body);
      const client = authenticateServiceClient(store, creds.clientId, creds.clientSecret);
      if (!client) {
        logAudit(store, creds.clientId || "unknown", "", "token.client_credentials.denied");
        saveStore(cfg.dataDir, store);
        return send(res, 401, { error: "invalid_client" });
      }
      const scope = body.scope || "";
      const sites = serviceClientSites(client, scope);
      const tokens = issueServiceToken(cfg, store, { client, sites, scope });
      logAudit(store, client.clientId, client.orgId, "token.client_credentials", { sites, scope });
      saveStore(cfg.dataDir, store);
      return send(res, 200, {
        access_token: tokens.access,
        token_type: "Bearer",
        expires_in: 3600,
        scope: sites.join(" "),
      });
    }
    return send(res, 400, { error: "unsupported_grant_type" });
  }

  async function wizardPost(req, res, store, ctxUser, pageCtx) {
    const tenant = store.tenants[ctxUser.tenantId];
    if (!canConfigureProvider(cfg, store, ctxUser.user, tenant)) return html(res, 403, renderError("Provider configuration is locked", pageCtx));
    const body = parseBody(req, await readBody(req));
    const step = Number(body.step || 1);
    store.wizard[tenant.id] = store.wizard[tenant.id] || {};
    const wiz = store.wizard[tenant.id];
    if (step === 1) {
      if (!providerAllowed(tenant, body.provider)) return html(res, 403, renderError("Provider not allowed by superadmin policy", pageCtx));
      wiz.provider = body.provider;
      saveStore(cfg.dataDir, store);
      return redirect(res, "/identity/wizard?step=2");
    }
    if (step === 3) {
      wiz.tenantId = body.tenantId;
      wiz.clientId = body.clientId;
      wiz.domains = String(body.domains || "").split(",").map((s) => s.trim()).filter(Boolean);
      delete wiz.clientSecret;
      if (body.clientSecret) {
        wiz.clientSecretEnc = encryptSecret(cfg.secretsKey, body.clientSecret);
      } else if (!wiz.clientSecretEnc) {
        const installed = tenant.providers?.[wiz.provider || "entra"]?.clientSecretEnc;
        if (installed) wiz.clientSecretEnc = installed;
      }
      if (wiz.provider === "oidc" && wiz.tenantId) {
        wiz.discovery = await loadOidcDiscovery(wiz.tenantId, fetchImpl);
      }
      saveStore(cfg.dataDir, store);
      return redirect(res, "/identity/wizard?step=4");
    }
    if (step === 4) {
      const rules = [];
      for (let i = 0; i < 10; i++) {
        if (!body[`value${i}`]) continue;
        rules.push({
          claim: body[`claim${i}`] || "groups",
          value: body[`value${i}`],
          orgRole: body[`orgRole${i}`] || "member",
          projectRole: body[`projectRole${i}`] || "viewer",
          projects: body[`projectRole${i}`] === "editor" ? ["core-evals"] : "*",
        });
      }
      if (rules.length) tenant.mapping = { ...(tenant.mapping || {}), rules, defaults: tenant.mapping?.defaults || { orgRole: "member", projectRole: "viewer", projects: "*" } };
      saveStore(cfg.dataDir, store);
      return redirect(res, "/identity/wizard?step=5");
    }
    if (step === 5) {
      if (cfg.demo) {
        const claims = demoClaims(wiz.provider || "entra", tenant);
        const mapped = mapRoles(claims, tenant.mapping);
        tenant.lastTest = {
          ok: true,
          at: new Date().toISOString(),
          email: claims.email,
          groups: claims.groups,
          roles: mapped.orgRole,
          draft: draftFingerprint(wiz),
        };
        logAudit(store, ctxUser.user.login, tenant.id, "provider.test", { demo: true });
        saveStore(cfg.dataDir, store);
        return redirect(res, "/identity/wizard?step=5");
      }
      saveStore(cfg.dataDir, store);
      return startProvider(req, res, store, { tenant, provider: wiz.provider || "entra", flow: { test: true } });
    }
    if (step === 6) {
      const provider = wiz.provider || "entra";
      if (!providerAllowed(tenant, provider)) return html(res, 403, renderError("Provider not allowed", pageCtx));
      if (wiz.clientSecret) {
        wiz.clientSecretEnc = encryptSecret(cfg.secretsKey, wiz.clientSecret);
        delete wiz.clientSecret;
      }
      if (wiz.clientSecretEnc) {
        tenant.providers[provider] = {
          tenantId: wiz.tenantId,
          issuer: wiz.tenantId,
          clientId: wiz.clientId,
          clientSecretEnc: wiz.clientSecretEnc,
          rotatedAt: new Date().toISOString(),
        };
      }
      if (wiz.domains) tenant.discoveryDomains = wiz.domains;
      if (body.enable === "1") {
        if (!tenant.lastTest?.ok || !draftMatchesTest(tenant.lastTest, wiz)) {
          return html(res, 400, renderError("Run a successful test sign-in for these credentials before enabling.", pageCtx));
        }
        tenant.activeProvider = provider;
        logAudit(store, ctxUser.user.login, tenant.id, "provider.enable", { provider });
      } else {
        logAudit(store, ctxUser.user.login, tenant.id, "provider.save", { provider });
      }
      saveStore(cfg.dataDir, store);
      return redirect(res, "/identity");
    }
    return redirect(res, "/identity/wizard?step=1");
  }

  function serveFile(res, root, pathname, prefix) {
    const rel = normalize(pathname.slice(prefix.length)).replace(/^(\.\.[/\\])+/, "");
    const path = join(root, rel);
    if (!path.startsWith(root) || !existsSync(path) || !statSync(path).isFile()) {
      return send(res, 404, "not found", { "Content-Type": "text/plain" });
    }
    const type = MIME[extname(path)] || "application/octet-stream";
    send(res, 200, readFileSync(path), { "Content-Type": type, "Cache-Control": "public, max-age=300" });
  }

  function serveStatic(res, pathname) {
    return serveFile(res, PUBLIC_DIR, pathname, "");
  }

  function serveScreenshot(res, pathname) {
    const name = pathname.slice("/docs/screenshots/".length);
    const baked = join(PUBLIC_DIR, "docs/screenshots", name);
    if (existsSync(baked) && statSync(baked).isFile()) {
      return serveFile(res, join(PUBLIC_DIR, "docs/screenshots"), pathname, "/docs/screenshots/");
    }
    return serveFile(res, REPO_SCREENSHOT_DIR, pathname, "/docs/screenshots/");
  }

  const server = createServer((req, res) => {
    withStoreLock(cfg.dataDir, () => handle(req, res)).catch((err) => {
      console.error("auth error", err.message);
      send(res, err.status || 500, { error: "server_error" });
    });
  });

  return { cfg, server, jwtKey, handle };
}

function loginFlowError(store, request) {
  if (!request.client_id && !request.redirect_uri && !request.code_challenge) return "";
  if (request.code_challenge_method !== "S256" || !request.code_challenge || !request.state || !request.nonce) {
    return "PKCE S256, state and nonce required";
  }
  if (!clientRedirectOk(store, request.client_id, request.redirect_uri)) return "redirect_uri not allowed";
  return "";
}

function loginFlowFromRequest(request) {
  if (request.client_id && allowedCliRedirect(request.redirect_uri)) {
    return { cli: cliFlowFromQuery(request), next: request.next };
  }
  if (request.client_id) {
    return {
      oidc: {
        clientId: request.client_id,
        redirectUri: request.redirect_uri,
        challenge: request.code_challenge,
        nonce: request.nonce,
        state: request.state,
        site: request.client_id,
        scope: request.scope || "",
      },
      next: request.next,
    };
  }
  if (request.next && safeNextPath(request.next)) return { next: request.next };
  return {};
}

function cliFlowFromQuery(q) {
  return {
    clientId: q.client_id || "botz-cli",
    redirectUri: q.redirect_uri,
    challenge: q.code_challenge,
    nonce: q.nonce,
    state: q.state,
    scope: q.scope || "",
  };
}

function safeNextPath(value) {
  const path = String(value || "");
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("://");
}

function clientCredentialsFrom(req, body) {
  const header = String(req.headers.authorization || "");
  if (header.startsWith("Basic ")) {
    try {
      const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
      const idx = decoded.indexOf(":");
      if (idx > 0) return { clientId: decoded.slice(0, idx), clientSecret: decoded.slice(idx + 1) };
    } catch {
      return { clientId: "", clientSecret: "" };
    }
  }
  return { clientId: body.client_id || "", clientSecret: body.client_secret || "" };
}

function draftFingerprint(wiz) {
  return {
    provider: wiz.provider || "",
    tenantId: wiz.tenantId || "",
    clientId: wiz.clientId || "",
    clientSecretEnc: wiz.clientSecretEnc || "",
  };
}

function draftMatchesTest(lastTest, wiz) {
  const draft = lastTest?.draft;
  if (!draft) return false;
  const current = draftFingerprint(wiz);
  return draft.provider === current.provider
    && draft.tenantId === current.tenantId
    && draft.clientId === current.clientId
    && draft.clientSecretEnc === current.clientSecretEnc;
}

function bearer(req) {
  const h = String(req.headers.authorization || "");
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}

export function startServer(overrides = {}) {
  const app = createAuthApp(overrides);
  app.server.listen(app.cfg.port, app.cfg.host, () => {
    console.log(`auth.botz.ai listening on ${app.cfg.host}:${app.cfg.port}`);
  });
  return app;
}
