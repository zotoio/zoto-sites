const ORG_RANK = { member: 1, org_admin: 2 };
const PROJECT_RANK = { viewer: 1, editor: 2, admin: 3 };

function higher(current, next, rank) {
  if (!next) return current;
  if (!current) return next;
  return (rank[next] || 0) > (rank[current] || 0) ? next : current;
}

function claimValues(claims, claim) {
  if (claim === "groups") return [...(claims.groups || [])];
  if (claim === "teams") return [...(claims.teams || [])];
  const value = claims[claim];
  if (Array.isArray(value)) return value.map(String);
  if (value == null || value === "") return [];
  return [String(value)];
}

export function mapRoles(claims, mapping = {}) {
  const rules = Array.isArray(mapping.rules) ? mapping.rules : [];
  const defaults = mapping.defaults || { orgRole: "member", projectRole: "viewer", projects: "*" };
  let orgRole = null;
  const projects = {};
  const matched = [];

  for (const rule of rules) {
    const claim = String(rule.claim || "groups");
    const wanted = String(rule.value || "").toLowerCase();
    const values = claimValues(claims, claim).map((v) => v.toLowerCase());
    if (!wanted || !values.includes(wanted)) continue;
    matched.push(rule);
    orgRole = higher(orgRole, rule.orgRole || "member", ORG_RANK);
    const projectRole = rule.projectRole || "viewer";
    const scope = rule.projects == null || rule.projects === "*" ? ["*"] : [].concat(rule.projects);
    for (const project of scope) {
      projects[project] = higher(projects[project], projectRole, PROJECT_RANK);
    }
  }

  if (!orgRole) orgRole = defaults.orgRole || "member";
  if (!Object.keys(projects).length) {
    const scope = defaults.projects == null || defaults.projects === "*" ? ["*"] : [].concat(defaults.projects);
    for (const project of scope) projects[project] = defaults.projectRole || "viewer";
  }

  return { orgRole, projects, matched, defaults };
}

export function previewMapping(sample, mapping) {
  return mapRoles(sample, mapping);
}
