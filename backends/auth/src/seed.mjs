import { encryptSecret } from "./crypto.mjs";
import { SITES } from "./config.mjs";

export function seedPlatform(store) {
  if (!store.tenants.zotoio) {
    store.tenants.zotoio = tenant("zotoio", {
      name: "zotoio",
      root: true,
      discoveryDomains: ["zoto.io"],
      policy: { allowedProviders: ["github"], orgAdminMayConfigure: false },
      activeProvider: "github",
    });
  }
  for (const site of SITES) {
    if (!store.clients[site]) {
      store.clients[site] = {
        client_id: site,
        redirect_uris: [`https://${site}.botz.ai/auth/callback`, `http://127.0.0.1:8780/auth/callback`],
        public: true,
      };
    }
  }
  if (!store.clients["botz-cli"]) {
    store.clients["botz-cli"] = {
      client_id: "botz-cli",
      redirect_uris: [],
      public: true,
      loopback: true,
    };
  }
  return store;
}

export function seedDemo(store, cfg) {
  seedPlatform(store);
  if (store.tenants["acme-partner"]) return store;
  const now = Date.now();
  store.tenants.zotoio = tenant("zotoio", {
    name: "zotoio",
    root: true,
    discoveryDomains: ["zoto.io"],
    policy: { allowedProviders: ["github"], orgAdminMayConfigure: false },
    activeProvider: "github",
  });
  store.tenants["acme-partner"] = tenant("acme-partner", {
    name: "acme-partner",
    discoveryDomains: ["acme-partner.example"],
    policy: { allowedProviders: ["github", "entra"], orgAdminMayConfigure: true },
    activeProvider: "entra",
    providers: {
      entra: {
        tenantId: "7b2e4d10-1111-2222-3333-c41ac41ac41a",
        clientId: "4f9a8c32-aaaa-bbbb-cccc-e207e207e207",
        clientSecretEnc: encryptSecret(cfg.secretsKey, "demo-entra-secret-not-for-prod"),
        rotatedAt: "2027-01-01T00:00:00.000Z",
      },
    },
    mapping: {
      rules: [
        { claim: "groups", value: "Botz-Org-Admins", orgRole: "org_admin", projectRole: "admin", projects: "*" },
        { claim: "groups", value: "Botz-Eval-Editors", orgRole: "member", projectRole: "editor", projects: ["core-evals"] },
        { claim: "groups", value: "Botz-Viewers", orgRole: "member", projectRole: "viewer", projects: "*" },
      ],
      defaults: { orgRole: "member", projectRole: "viewer", projects: "*" },
    },
    lastTest: { ok: true, at: "2027-01-01T04:08:00.000Z", email: "alex@acme-partner.example", groups: ["Botz-Eval-Editors"], roles: "Org Member · core-evals Project Editor" },
  });
  store.tenants.northwind = tenant("northwind", {
    name: "northwind",
    discoveryDomains: ["northwind.example"],
    policy: { allowedProviders: ["github", "entra", "oidc"], orgAdminMayConfigure: true },
    activeProvider: "github",
  });
  store.tenants["demo-sandbox"] = tenant("demo-sandbox", {
    name: "demo-sandbox",
    discoveryDomains: [],
    policy: { allowedProviders: ["github"], orgAdminMayConfigure: false },
    activeProvider: "github",
  });

  store.users["github:wyvern8"] = user("github:wyvern8", {
    login: "wyvern8",
    email: "andrew@zoto.io",
    display: "wyvern8",
    provider: "github",
    superadmin: true,
    orgId: "zotoio",
  });
  store.users["entra:alex@acme-partner.example"] = user("entra:alex@acme-partner.example", {
    login: "alex-admin",
    email: "alex@acme-partner.example",
    display: "alex-admin",
    provider: "entra",
    orgId: "acme-partner",
  });
  store.memberships["github:wyvern8:zotoio"] = { orgRole: "org_admin", projects: { "*": "admin" } };
  store.memberships["entra:alex@acme-partner.example:acme-partner"] = {
    orgRole: "org_admin",
    projects: { "*": "admin", "core-evals": "editor" },
  };
  store.grants["github:wyvern8:zotoio"] = { sites: [...SITES] };
  store.grants["entra:alex@acme-partner.example:acme-partner"] = { sites: ["analysis", "mcp", "swarm"] };
  store.accessRequests.push({
    id: "req-demo-1",
    userId: "github:newbie",
    login: "newbie",
    email: "newbie@example.com",
    orgId: "zotoio",
    sites: ["analysis"],
    status: "pending",
    createdAt: new Date(now).toISOString(),
    note: "Need analysis.botz.ai for eval runs",
  });
  store.users["github:newbie"] = user("github:newbie", {
    login: "newbie",
    email: "newbie@example.com",
    display: "newbie",
    provider: "github",
    orgId: "zotoio",
  });
  seedPlatform(store);
  return store;
}

function tenant(id, extra) {
  return {
    id,
    slug: id,
    mapping: { rules: [], defaults: { orgRole: "member", projectRole: "viewer", projects: "*" } },
    providers: {},
    lastTest: null,
    ...extra,
  };
}

function user(id, extra) {
  return { id, createdAt: new Date().toISOString(), ...extra };
}
