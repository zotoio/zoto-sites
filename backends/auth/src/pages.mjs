import { SITES } from "./config.mjs";
import { maskSecret } from "./crypto.mjs";
import { grantedSites, isOrgAdmin, isSuperadmin } from "./policy.mjs";

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function layout({ title, body, user, store, tenantId, active, demo, cfg }) {
  const tenant = store?.tenants?.[tenantId] || {};
  const sites = user && store ? grantedSites(store, user, tenantId) : [];
  const superadmin = Boolean(user && isSuperadmin(cfg || { superadminLogins: [] }, user));
  const nav = [];
  if (user) {
    nav.push(["Dashboard", "/dashboard", "dashboard"]);
    nav.push(["Access requests", "/access-requests", "access"]);
    if (superadmin) {
      nav.push(["IAM & Tenancy", "/iam", "iam"]);
    }
    if (superadmin || isOrgAdmin(store, user, tenantId)) {
      nav.push(["Identity provider", "/identity", "identity"]);
      nav.push(["Service clients", "/clients", "clients"]);
    }
    nav.push(["Audit log", "/audit", "audit"]);
    nav.push(["Docs", "/docs", "docs"]);
  }
  const shell = user
    ? `<div class="zs-app">
        <header class="zs-topbar" role="banner">
          <a class="zs-lockup" href="/dashboard"><span class="zs-word">botz.ai</span><span class="zs-line">AUTH</span></a>
          <span class="zs-pill">Sites (${sites.length}/4)</span>
          <span class="muted">Org: ${esc(tenant.name || tenantId)}</span>
          <span style="flex:1"></span>
          <span class="zs-pill">${esc(user.display || user.login)} · ${superadmin ? "Superadmin" : isOrgAdmin(store, user, tenantId) ? "Org Admin" : "Member"}</span>
          <div class="top-user">
            <button type="button" data-zs-user-trigger aria-controls="user-menu" aria-expanded="false">${esc(user.login)}</button>
            <div id="user-menu" data-zs-user-menu hidden>
              <a href="/sso/logout">Sign out</a>
            </div>
          </div>
        </header>
        <div class="zs-body">
          <nav class="zs-nav" aria-label="Primary">
            <div>
              <div class="zs-nav-label">Auth workspace</div>
              ${nav.map(([label, href, id]) => `<a class="zs-nav-item${active === id ? " is-active" : ""}" href="${href}">${label}</a>`).join("")}
            </div>
            <div class="zs-status-footer">SSO · auth.botz.ai</div>
          </nav>
          <main class="zs-main">${body}</main>
        </div>
        ${demo ? `<footer class="zs-example-banner">Example data · demo seed</footer>` : ""}
      </div>`
    : body;
  return `<!doctype html>
<html lang="en" data-site="auth" data-zs-color-mode="dark">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${esc(title)} · auth.botz.ai</title>
  <link rel="stylesheet" href="/assets/tokens.css"/>
  <link rel="stylesheet" href="/assets/zoto-surface.css"/>
  <link rel="stylesheet" href="/assets/auth.css"/>
</head>
<body>
${shell}
<script src="/assets/zoto-surface.js"></script>
<script>ZotoSurface.init({ site: "auth", colorMode: "dark" });</script>
</body></html>`;
}

export function renderSignIn({ discovery, email, org, error, request, demo, githubReady }) {
  const provider = discovery?.matched ? discovery.provider || "github" : "github";
  const providerLabel = provider === "entra" ? "Microsoft Entra ID" : provider === "oidc" ? "OIDC" : "GitHub";
  const discoverHtml = discovery?.matched
    ? `<div class="org-row"><span>${esc(discovery.domain || org || discovery.tenant)} → <b>${esc(discovery.tenant)}</b></span><span class="zs-pill">${esc(providerLabel)}</span></div>`
    : email || org
      ? `<div class="org-row"><span>Continue with GitHub</span><span class="zs-pill">GitHub</span></div>`
      : "";
  return layout({
    title: "Sign in",
    demo,
    body: `<div class="auth-wrap"><form class="auth-card" method="get" action="/login">
      <div class="row"><a class="zs-lockup" href="/"><span class="zs-word">botz.ai</span><span class="zs-line">AUTH</span></a><span style="flex:1"></span><span class="zs-pill">auth.botz.ai</span></div>
      <div><h1>Sign in to Botz</h1><div class="muted">One session for analysis, mcp, swarm and studio.</div></div>
      ${error ? `<div class="banner-err">${esc(error)}</div>` : ""}
      <label>Work email<input name="email" type="email" value="${esc(email || "")}" placeholder="you@company.example"/></label>
      <label>Organisation (optional)<input name="org" value="${esc(org || "")}" placeholder="org-slug" autocomplete="organization"/></label>
      ${discoverHtml}
      ${request?.client_id ? `<input type="hidden" name="client_id" value="${esc(request.client_id)}"/>` : ""}
      ${request?.redirect_uri ? `<input type="hidden" name="redirect_uri" value="${esc(request.redirect_uri)}"/>` : ""}
      ${request?.state ? `<input type="hidden" name="state" value="${esc(request.state)}"/>` : ""}
      ${request?.nonce ? `<input type="hidden" name="nonce" value="${esc(request.nonce)}"/>` : ""}
      ${request?.code_challenge ? `<input type="hidden" name="code_challenge" value="${esc(request.code_challenge)}"/>` : ""}
      ${request?.code_challenge_method ? `<input type="hidden" name="code_challenge_method" value="${esc(request.code_challenge_method)}"/>` : ""}
      ${request?.scope ? `<input type="hidden" name="scope" value="${esc(request.scope)}"/>` : ""}
      ${request?.next ? `<input type="hidden" name="next" value="${esc(request.next)}"/>` : ""}
      ${request?.response_type ? `<input type="hidden" name="response_type" value="${esc(request.response_type)}"/>` : ""}
      ${(email || org) ? `<button class="primary" name="continue" value="1">Continue with ${esc(providerLabel)}</button>` : `<button class="primary" name="lookup" value="1">Continue</button>`}
      <div class="muted" style="text-align:center">or</div>
      <button name="provider" value="github">Continue with GitHub (default)</button>
      ${request?.redirect_uri ? `<div class="muted">Requested by: ${esc(request.client_id || "relying site")} · PKCE S256</div>` : ""}
      ${demo ? `<div class="muted">Demo sign-in</div>
        <button name="demo" value="wyvern8">Demo: wyvern8 (superadmin)</button>
        <button name="demo" value="alex-admin">Demo: alex-admin (acme-partner)</button>` : ""}
      ${!githubReady && !demo ? `<div class="muted">GitHub OAuth is not configured; sign-in returns 503 until AUTH_GITHUB_CLIENT_ID is set.</div>` : ""}
    </form></div>`,
  });
}

export function renderDashboard(ctx) {
  const { user, store, tenantId } = ctx;
  const sites = grantedSites(store, user, tenantId);
  return layout({
    ...ctx,
    title: "Dashboard",
    active: "dashboard",
    body: `<div class="page-head"><div><h1>Dashboard</h1><div class="muted">Signed in as ${esc(user.email || user.login)} via ${esc(user.provider)}</div></div></div>
      <div class="grid-2">
        <div class="card"><b>Organisation</b><div>${esc(tenantId)}</div><div class="muted">Role ${(store.memberships[`${user.id}:${tenantId}`] || {}).orgRole || "member"}</div></div>
        <div class="card"><b>Granted sites</b><div>${sites.map((s) => `<span class="zs-pill">${s}</span>`).join(" ") || "None yet — request access"}</div></div>
      </div>
      <div class="card" style="margin-top:12px"><b>Sites</b>
        ${SITES.map((s) => `<div class="org-row"><span>${s}.botz.ai</span><span class="zs-pill">${sites.includes(s) ? "Granted" : "Not granted"}</span></div>`).join("")}
      </div>`,
  });
}

export function renderIam(ctx) {
  const rows = Object.values(ctx.store.tenants).map((t) => {
    const p = t.policy || {};
    const allowed = p.allowedProviders || ["github"];
    return `<tr>
      <td><b>${esc(t.id)}${t.root ? " · Root" : ""}</b></td>
      <td>${allowed.includes("github") ? "On" : "Off"}</td>
      <td>${allowed.includes("entra") ? "On" : "Off"}</td>
      <td>${allowed.includes("oidc") ? "On" : "Off"}</td>
      <td>${p.orgAdminMayConfigure ? "Allowed" : t.root ? "Superadmin only" : "Locked"}</td>
      <td>${esc(t.activeProvider)}</td>
      <td>
        <form method="post" action="/iam/policy" class="row">
          <input type="hidden" name="tenant" value="${esc(t.id)}"/>
          <label><input type="checkbox" name="github" ${allowed.includes("github") ? "checked" : ""}/> GitHub</label>
          <label><input type="checkbox" name="entra" ${allowed.includes("entra") ? "checked" : ""}/> Entra</label>
          <label><input type="checkbox" name="oidc" ${allowed.includes("oidc") ? "checked" : ""}/> OIDC</label>
          <label><input type="checkbox" name="orgAdminMayConfigure" ${p.orgAdminMayConfigure ? "checked" : ""}/> Org admin may configure</label>
          <button class="primary">Save</button>
        </form>
      </td>
    </tr>`;
  }).join("");
  return layout({
    ...ctx,
    title: "IAM",
    active: "iam",
    body: `<div class="page-head"><div><h1>IAM, Multi-Tenancy & Sign-in Providers</h1><div class="muted">Superadmin decides which providers each tenant may use.</div></div></div>
      <div class="card"><b>Tenant Sign-in Provider Policy</b>
      <table data-zs-sortable><thead><tr><th>Tenant org</th><th>GitHub</th><th>Entra ID</th><th>Other OIDC</th><th>Org admin may configure</th><th>Active provider</th><th>Update</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <div class="muted">Turning a provider off disables it at the next sign-in; members fall back to GitHub. Every change is written to the audit log.</div></div>`,
  });
}

export function renderIdentity(ctx) {
  const t = ctx.store.tenants[ctx.tenantId];
  const entra = t.providers?.entra || {};
  const oidc = t.providers?.oidc || {};
  const secret = entra.clientSecretEnc || oidc.clientSecretEnc ? maskSecret() : "Not set";
  return layout({
    ...ctx,
    title: "Identity provider",
    active: "identity",
    body: `<div class="page-head"><div><h1>Identity Provider</h1><div class="muted">Org: ${esc(t.id)} · How members sign in.</div></div>
      <a class="btn btn-primary" href="/identity/wizard?step=1">Open setup wizard</a></div>
      <div class="grid-2">
        <div class="card"><div class="row"><b>Current provider</b><span class="zs-pill zs-pill--pass">${esc(t.activeProvider)}</span></div>
          <div class="grid-2">
            <label>Provider<input readonly value="${esc(t.activeProvider)}"/></label>
            <label>Tenant / issuer<input readonly class="mono" value="${esc(entra.tenantId || oidc.issuer || "GitHub")}"/></label>
            <label>Client ID<input readonly class="mono" value="${esc(entra.clientId || oidc.clientId || "")}"/></label>
            <label>Client secret<input readonly value="${esc(secret)}"/></label>
            <label>Discovery domains<input readonly value="${esc((t.discoveryDomains || []).join(", "))}"/></label>
            <label>Group mapping<input readonly value="${(t.mapping?.rules || []).length} rules + default"/></label>
          </div>
          <div class="row">
            <a class="btn" href="/identity/wizard?step=4">Edit mapping</a>
            <a class="btn" href="/identity/wizard?step=3">Rotate secret</a>
            <a class="btn" href="/identity/wizard?step=5">Run test sign-in</a>
            <form method="post" action="/identity/rollback"><button class="btn-danger">Roll back to GitHub</button></form>
          </div>
        </div>
        <div class="card"><b>Policy from superadmin</b>
          <div class="org-row"><span>Allowed providers</span><span class="zs-pill">${esc((t.policy?.allowedProviders || []).join(", "))}</span></div>
          <div class="org-row"><span>Org admin may configure</span><span class="zs-pill">${t.policy?.orgAdminMayConfigure ? "Yes" : "No"}</span></div>
          <div class="org-row"><span>GitHub fallback</span><span class="zs-pill">Kept for rollback</span></div>
          <div class="org-row"><span>Last test sign-in</span><span class="zs-pill">${t.lastTest?.ok ? "Passed" : "Not run"}</span></div>
        </div>
      </div>`,
  });
}

export function renderWizard(ctx, step) {
  const t = ctx.store.tenants[ctx.tenantId];
  const allowed = t.policy?.allowedProviders || ["github"];
  const wiz = ctx.store.wizard[ctx.tenantId] || { provider: t.activeProvider === "github" ? "entra" : t.activeProvider };
  const steps = ["Provider", "Register app", "Credentials", "Role mapping", "Test sign-in", "Enable"];
  const stepper = `<div class="stepper">${steps.map((s, i) => `<span class="step ${i + 1 === step ? "on" : i + 1 < step ? "done" : ""}">${i + 1 < step ? "✓" : i + 1} ${s}</span>`).join("")}</div>`;
  let inner = "";
  if (step === 1) {
    inner = `<div class="card"><div class="row">
      ${["github", "entra", "oidc"].map((p) => {
        const ok = allowed.includes(p);
        const title = p === "github" ? "GitHub" : p === "entra" ? "Microsoft Entra ID" : "Other OIDC provider";
        return `<form method="post" action="/identity/wizard"><input type="hidden" name="step" value="1"/><input type="hidden" name="provider" value="${p}"/>
          <button class="choice ${wiz.provider === p ? "selected" : ""} ${ok ? "" : "disabled"}" ${ok ? "" : "disabled"}>${title}<div class="muted">${ok ? "Allowed by superadmin" : "Not allowed for this tenant"}</div></button></form>`;
      }).join("")}
    </div><div class="row" style="justify-content:flex-end"><a class="btn btn-primary" href="/identity/wizard?step=2">Next: Register app</a></div></div>`;
  } else if (step === 2) {
    const redirect = `${ctx.cfg.publicOrigin}/sso/oidc/callback`;
    inner = `<div class="card"><b>Copy these into your app registration</b>
      <label>Redirect URI (Web platform)<input readonly class="mono" value="${esc(redirect)}"/></label>
      <label>Front-channel logout URL<input readonly class="mono" value="${esc(ctx.cfg.publicOrigin)}/sso/logout"/></label>
      <div class="muted">Supported account types: this organisational directory only. Token configuration: add the groups claim. API permissions: openid, profile, email (delegated). Certificates &amp; secrets: create a client secret, then continue.</div>
      <div class="row" style="justify-content:space-between"><a class="btn" href="/identity/wizard?step=1">Back</a><a class="btn btn-primary" href="/identity/wizard?step=3">Next: Credentials</a></div></div>`;
  } else if (step === 3) {
    inner = `<form class="card" method="post" action="/identity/wizard">
      <input type="hidden" name="step" value="3"/>
      <div class="grid-2">
        <label>Tenant ID / issuer<input name="tenantId" class="mono" value="${esc(wiz.tenantId || t.providers?.entra?.tenantId || "")}"/></label>
        <label>Client ID<input name="clientId" class="mono" value="${esc(wiz.clientId || t.providers?.entra?.clientId || t.providers?.oidc?.clientId || "")}"/></label>
      </div>
      <label>Client secret<input name="clientSecret" type="password" placeholder="••••••••••••"/></label>
      <label>Discovery domains (comma separated)<input name="domains" value="${esc((wiz.domains || t.discoveryDomains || []).join(", "))}"/></label>
      <div class="row" style="justify-content:space-between"><a class="btn" href="/identity/wizard?step=2">Back</a><button class="primary">Next: Role mapping</button></div>
    </form>`;
  } else if (step === 4) {
    const rules = wiz.rules || t.mapping?.rules || [];
    inner = `<form class="card" method="post" action="/identity/wizard">
      <input type="hidden" name="step" value="4"/>
      <b>Claim and group mapping</b>
      <table><thead><tr><th>Claim</th><th>Group / value</th><th>Org role</th><th>Project role</th></tr></thead>
      <tbody>${rules.map((r, i) => `<tr><td><input name="claim${i}" value="${esc(r.claim)}"/></td><td><input name="value${i}" value="${esc(r.value)}"/></td><td><input name="orgRole${i}" value="${esc(r.orgRole)}"/></td><td><input name="projectRole${i}" value="${esc(r.projectRole)}"/></td></tr>`).join("")}
      <tr><td>(no match)</td><td>Default</td><td>Member</td><td>Viewer</td></tr></tbody></table>
      <div class="card"><div class="muted">PREVIEW</div>
        <div>Sample user alex@acme-partner.example · groups: Botz-Eval-Editors, Botz-Viewers</div>
        <div class="row"><span class="zs-pill">Org: Member</span><span class="zs-pill">core-evals: Project Editor</span><span class="zs-pill">other projects: Viewer</span></div>
      </div>
      <div class="row" style="justify-content:space-between"><a class="btn" href="/identity/wizard?step=3">Back</a><button class="primary">Next: Test sign-in</button></div>
    </form>`;
  } else if (step === 5) {
    const test = t.lastTest;
    inner = `<div class="card"><div class="row"><b>Test sign-in</b>
      <form method="post" action="/identity/wizard"><input type="hidden" name="step" value="5"/><button class="primary">Run test sign-in</button></form></div>
      <div class="muted">The org keeps signing in with the current provider during the test.</div>
      ${test ? `<div class="${test.ok ? "banner-ok" : "banner-err"}"><span class="zs-pill">${test.ok ? "Test passed" : "Test failed"}</span>
        <div>Signed in as: ${esc(test.email || "")}</div>
        <div>Groups received: ${esc((test.groups || []).join(", "))}</div>
        <div>Mapped roles: ${esc(test.roles || "")}</div></div>` : ""}
      <div class="row" style="justify-content:space-between"><a class="btn" href="/identity/wizard?step=4">Back</a><a class="btn btn-primary" href="/identity/wizard?step=6">Next: Enable</a></div></div>`;
  } else {
    inner = `<div class="card"><b>Review and enable</b>
      <table><tbody>
        <tr><td>Provider</td><td>${esc(wiz.provider || t.activeProvider)}</td></tr>
        <tr><td>Discovery domain</td><td>${esc((t.discoveryDomains || []).join(", "))}</td></tr>
        <tr><td>Client secret</td><td>${maskSecret()} (encrypted)</td></tr>
        <tr><td>Role mapping</td><td>${(t.mapping?.rules || []).length} rules + default</td></tr>
        <tr><td>Test sign-in</td><td>${t.lastTest?.ok ? "Passed" : "Required"}</td></tr>
        <tr><td>Rollback</td><td>GitHub stays enabled as fallback</td></tr>
      </tbody></table>
      <div class="row" style="justify-content:space-between">
        <a class="btn" href="/identity/wizard?step=5">Back</a>
        <div class="row">
          <form method="post" action="/identity/wizard"><input type="hidden" name="step" value="6"/><input type="hidden" name="enable" value="0"/><button>Save without enabling</button></form>
          <form method="post" action="/identity/wizard"><input type="hidden" name="step" value="6"/><input type="hidden" name="enable" value="1"/><button class="primary">Enable provider</button></form>
        </div>
      </div></div>`;
  }
  return layout({
    ...ctx,
    title: "Setup wizard",
    active: "identity",
    body: `<div class="page-head"><div><h1>Set up a sign-in provider</h1><div class="muted">Org: ${esc(t.id)} · Step ${step} of 6</div></div></div>${stepper}${inner}`,
  });
}

export function renderAccess(ctx) {
  const superadmin = isSuperadmin(ctx.cfg || { superadminLogins: [] }, ctx.user);
  const rows = ctx.store.accessRequests.map((r) => `<tr>
    <td>${esc(r.login)}</td><td>${esc(r.email)}</td><td>${esc(r.orgId)}</td><td>${esc((r.sites || []).join(", "))}</td><td>${esc(r.status)}</td>
    <td>${r.status === "pending" && superadmin ? `<form method="post" action="/access-requests/decide" class="row">
      <input type="hidden" name="id" value="${esc(r.id)}"/>
      ${SITES.map((s) => `<label><input type="checkbox" name="${s}" ${(r.sites || []).includes(s) ? "checked" : ""}/> ${s}</label>`).join("")}
      <button class="primary" name="decision" value="approve">Approve</button>
      <button name="decision" value="deny">Deny</button>
    </form>` : ""}</td></tr>`).join("");
  return layout({
    ...ctx,
    title: "Access requests",
    active: "access",
    body: `<div class="page-head"><div><h1>Access requests</h1><div class="muted">Approve and tick which sites the user or org receives.</div></div></div>
      ${!superadmin ? `<form class="card" method="post" action="/access-requests">
        <label>Sites requested ${SITES.map((s) => `<label><input type="checkbox" name="${s}"/> ${s}</label>`).join("")}</label>
        <label>Note<textarea name="note"></textarea></label>
        <button class="primary">Submit request</button></form>` : ""}
      <table data-zs-sortable><thead><tr><th>User</th><th>Email</th><th>Org</th><th>Sites</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>`,
  });
}

export function renderAudit(ctx) {
  const rows = ctx.store.audit.slice(0, 100).map((e) => `<tr><td>${esc(e.at)}</td><td>${esc(e.actor)}</td><td>${esc(e.tenantId)}</td><td>${esc(e.action)}</td></tr>`).join("");
  return layout({
    ...ctx,
    title: "Audit",
    active: "audit",
    body: `<div class="page-head"><div><h1>Audit log</h1></div></div>
      <table data-zs-sortable><thead><tr><th>Time</th><th>Actor</th><th>Tenant</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>`,
  });
}

const DOCS = [
  ["overview", "1. Overview: sign-in providers per tenant", "signin-discovery.png"],
  ["policy", "2. Superadmin provider policy", "policy.png"],
  ["wizard-1", "3. Wizard step 1: Choose the provider", "wizard-1.png"],
  ["wizard-2", "4. Wizard step 2: Register the app", "wizard-2.png"],
  ["wizard-3", "5. Wizard step 3: Enter credentials", "wizard-3.png"],
  ["wizard-4", "6. Wizard step 4: Map claims and groups to roles", "wizard-4.png"],
  ["wizard-5", "7. Wizard step 5: Test sign-in", "wizard-5.png"],
  ["wizard-6", "8. Wizard step 6: Enable and roll back", "wizard-6.png"],
  ["cli", "9. CLI login", "docs-cli.png"],
  ["cli-commands", "10. CLI command reference", "docs-cli.png"],
  ["ci", "11. CI and API keys", "docs-ci.png"],
  ["client-credentials", "12. CI client credentials", "docs-ci.png"],
  ["scopes", "13. OAuth scopes", "docs-cli.png"],
  ["troubleshooting", "14. Troubleshooting", "error-redirect.png"],
];

export function renderDocs(ctx, slug) {
  const page = DOCS.find((d) => d[0] === slug);
  const list = DOCS.map(([id, title]) => `<a class="zs-nav-item${slug === id ? " is-active" : ""}" href="/docs/${id}">${esc(title)}</a>`).join("");
  const shot = page ? `/docs/screenshots/${page[2]}` : "";
  const body = page
    ? `<article class="docs card"><h1>${esc(page[1])}</h1>
        <div class="docs-copy">${docsCopy(page[0])}</div>
        <p><img src="${shot}" alt="${esc(page[1])} screenshot"/></p>
        <p><a href="/docs">All docs</a></p></article>`
    : `<div class="page-head"><div><h1>Docs</h1><div class="muted">Per-tenant providers, wizard, CLI login, CI keys.</div></div></div>
       <div class="card">${DOCS.map(([id, title]) => `<div class="org-row"><a href="/docs/${id}">${esc(title)}</a></div>`).join("")}</div>`;
  if (!ctx.user) {
    return layout({
      title: "Docs",
      body: `<div class="auth-wrap" style="align-items:flex-start;padding:32px"><div style="width:min(960px,100%)">${body}</div></div>`,
    });
  }
  return layout({ ...ctx, title: "Docs", active: "docs", body });
}

function docsCopy(slug) {
  const copy = {
    overview: "GitHub is the default provider. A tenant may use Microsoft Entra ID or another OIDC provider when the superadmin allows it. Discovery uses the email domain or the chosen organisation.",
    policy: "The superadmin allowlist decides which providers a tenant may use and whether org admins may configure them.",
    "wizard-1": "Pick Microsoft Entra ID or another OIDC provider. Providers the superadmin has not allowed are disabled.",
    "wizard-2": "Copy the redirect URI https://auth.botz.ai/sso/oidc/callback into the Entra app registration. Enable ID tokens and the groups claim.",
    "wizard-3": "Enter tenant ID, client ID and client secret. The secret is encrypted at rest and only shown masked.",
    "wizard-4": "Map groups or claims to org and project roles. Highest matching role wins per scope. Graph sync covers large group sets.",
    "wizard-5": "Run a test sign-in and read the result before enabling. Members stay on the current provider during the test.",
    "wizard-6": "Enable the provider. GitHub remains the rollback path and takes effect at the next sign-in.",
    cli: "<p><code>botz login</code> opens the browser with a loopback callback. If you are not signed in, auth.botz.ai shows the same tenant discovery as the website: work email or organisation slug, then GitHub when the domain or slug is unknown. <code>botz login --org acme</code> sends the org hint immediately. <code>botz login --no-browser</code> uses the device code. Tokens go to the OS keychain when it is available, otherwise <code>~/.config/botz/auth.json</code> mode 0600.</p>",
    "cli-commands": `<p>Account commands for the unified Botz CLI:</p>
      <ul>
        <li><code>botz login [--no-browser] [--org &lt;org&gt;]</code> — sign in through auth.botz.ai</li>
        <li><code>botz logout</code> — revoke the refresh token and clear the keychain or file store</li>
        <li><code>botz whoami [--json]</code> — current user, org, project and granted sites</li>
        <li><code>botz auth token</code> — print a fresh access token for scripts</li>
        <li><code>botz org use &lt;org&gt;</code> / <code>botz project use &lt;project&gt;</code> — set context</li>
        <li><code>botz context show</code> / <code>botz context use --org --project</code></li>
      </ul>
      <p>Never pass bearer tokens as command-line arguments. Extensions receive <code>BOTZ_AUTH_TOKEN</code> in the environment.</p>`,
    ci: "<p>CI keeps <code>BOTZ_API_KEY</code> or <code>SWARM_TOKEN</code>. No browser is required. Those bearer keys stay valid for site APIs. Prefer OAuth client credentials when you want short-lived tokens bound to one organisation.</p>",
    "client-credentials": `<p>Org admins create a confidential client on <a href="/clients">Service clients</a>. The secret is shown once and stored as a SHA-256 hash. Rotate or revoke the client from the same page; both actions are written to the audit log.</p>
      <p>Exchange the credentials at <code>POST /oauth/token</code>:</p>
      <pre>grant_type=client_credentials
client_id=svc_…
client_secret=…
scope=analysis swarm</pre>
      <p>The access token is limited to that organisation and the sites granted to the client. Optional site scopes only narrow those grants. In CI:</p>
      <pre>BOTZ_CLIENT_CREDENTIALS=1
BOTZ_CLIENT_ID=…
BOTZ_CLIENT_SECRET=…</pre>
      <p>Keep <code>BOTZ_API_KEY</code> for pipelines that have not moved to client credentials.</p>`,
    scopes: "<p>Optional scopes <code>analysis</code>, <code>mcp</code>, <code>swarm</code> and <code>studio</code> map to the existing site grants. Access is still decided by roles and grants. A requested scope can only remove sites from the token; it cannot add a site the user or service client does not already have.</p>",
    troubleshooting: "<p>Redirect URI mismatch, expired client secret, missing group claims, locked-out org admin: roll back to GitHub from the Identity provider card. A revoked or rotated service client secret returns <code>invalid_client</code>.</p>",
  };
  return copy[slug] || "";
}

export function renderClients(ctx, { createdSecret, createdId, rotated } = {}) {
  const rows = Object.values(ctx.store.serviceClients || {})
    .filter((client) => client.orgId === ctx.tenantId)
    .map((client) => `<tr>
      <td>${esc(client.name)}</td>
      <td><code>${esc(client.clientId)}</code></td>
      <td>${esc((client.sites || []).join(", ") || "none")}</td>
      <td>${client.revoked ? "Revoked" : "Active"}</td>
      <td>${client.revoked ? "" : `<form method="post" action="/clients/rotate" class="row"><input type="hidden" name="client_id" value="${esc(client.clientId)}"/><button>Rotate secret</button></form>
        <form method="post" action="/clients/revoke" class="row"><input type="hidden" name="client_id" value="${esc(client.clientId)}"/><button>Revoke</button></form>`}</td>
    </tr>`).join("");
  const once = createdSecret
    ? `<div class="banner-ok"><b>${rotated ? "Rotated secret" : "Client secret"} for ${esc(createdId)}</b>
        <div>Copy this secret now. It is stored hashed and will not be shown again.</div>
        <pre>${esc(createdSecret)}</pre></div>`
    : "";
  return layout({
    ...ctx,
    title: "Service clients",
    active: "clients",
    body: `<div class="page-head"><div><h1>Service clients</h1><div class="muted">Confidential OAuth clients for CI. Tokens stay inside this organisation and the sites you grant.</div></div></div>
      ${once}
      <form class="card" method="post" action="/clients">
        <label>Name<input name="name" placeholder="github-actions" required/></label>
        <div class="muted">Sites</div>
        <div class="site-checks">${SITES.map((s) => `<label class="site-check"><input type="checkbox" name="${s}"/> ${s}</label>`).join("")}</div>
        <button class="primary">Create client</button>
      </form>
      <table data-zs-sortable><thead><tr><th>Name</th><th>Client ID</th><th>Sites</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>`,
  });
}

export function renderDevice(ctx, { error, approved, userCode } = {}) {
  return layout({
    ...ctx,
    title: "Device login",
    active: "dashboard",
    body: `<div class="card" style="max-width:420px"><h1>Approve CLI login</h1>
      ${error ? `<div class="banner-err">${esc(error)}</div>` : ""}
      ${approved ? `<div class="banner-ok">Approved. Return to the CLI.</div>` : `<form method="post" action="/device">
        <label>User code<input name="user_code" value="${esc(userCode || "")}" placeholder="WDJB-MJHT"/></label>
        <button class="primary">Approve</button></form>`}
    </div>`,
  });
}

export function renderError(message, ctx = {}) {
  if (ctx.user) {
    return layout({ ...ctx, title: "Error", body: `<div class="banner-err">${esc(message)}</div>` });
  }
  return layout({
    title: "Error",
    body: `<div class="auth-wrap"><div class="auth-card"><h1>Sign-in error</h1><div class="banner-err">${esc(message)}</div><a class="btn" href="/login">Back to sign in</a></div></div>`,
  });
}

export { DOCS };
