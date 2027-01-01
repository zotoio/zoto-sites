export function emailDomain(email) {
  const value = String(email || "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  return at > 0 ? value.slice(at + 1) : "";
}

export function discoverTenant(store, { email, org } = {}) {
  const tenants = Object.values(store.tenants || {});
  if (org) {
    const found = tenants.find((t) => t.id === org || t.slug === org);
    if (found) return { tenant: found, reason: "org" };
  }
  const domain = emailDomain(email);
  if (domain) {
    const found = tenants.find((t) => (t.discoveryDomains || []).map((d) => d.toLowerCase()).includes(domain));
    if (found) return { tenant: found, reason: "email-domain", domain };
  }
  const root = tenants.find((t) => t.root) || tenants[0] || null;
  return { tenant: root, reason: root ? "default" : "none", domain };
}

export function activeProviderFor(tenant) {
  if (!tenant) return "github";
  const allowed = tenant.policy?.allowedProviders || ["github"];
  const active = tenant.activeProvider || "github";
  if (!allowed.includes(active)) return allowed.includes("github") ? "github" : allowed[0];
  return active;
}

/** Public discovery never names the root tenant for an unknown domain or org slug. */
export function publicDiscovery(store, query = {}) {
  const discovery = discoverTenant(store, query);
  if (discovery.reason === "org" || discovery.reason === "email-domain") {
    return {
      matched: true,
      tenant: discovery.tenant.id,
      provider: activeProviderFor(discovery.tenant),
      reason: discovery.reason,
      domain: discovery.domain || "",
      resolved: discovery.tenant,
    };
  }
  return {
    matched: false,
    tenant: null,
    provider: "github",
    reason: "default",
    domain: discovery.domain || "",
    resolved: discovery.tenant,
  };
}
