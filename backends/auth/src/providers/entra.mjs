/** Port of botz-mcp EntraSSO: OIDC code flow + Microsoft Graph /me and /me/memberOf. */

export function entraEndpoints(cfg, tenant) {
  const tid = tenant || "organizations";
  return {
    authorize: `${cfg.entraLoginBase}/${tid}/oauth2/v2.0/authorize`,
    token: `${cfg.entraLoginBase}/${tid}/oauth2/v2.0/token`,
    discovery: `${cfg.entraLoginBase}/${tid}/v2.0/.well-known/openid-configuration`,
  };
}

export function entraAuthorizeUrl(cfg, provider, { state, nonce, challenge, redirectUri }) {
  const endpoints = entraEndpoints(cfg, provider.tenantId);
  const params = new URLSearchParams({
    client_id: provider.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid profile email User.Read GroupMember.Read.All",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${endpoints.authorize}?${params}`;
}

export async function fetchGraphGroups(cfg, accessToken, fetchImpl = fetch) {
  const groups = [];
  let url = `${cfg.graphBase}/v1.0/me/memberOf?$select=id,displayName`;
  while (url) {
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) break;
    const payload = await res.json();
    for (const entry of payload.value || []) {
      if (entry.id) groups.push(String(entry.id));
      if (entry.displayName) groups.push(String(entry.displayName));
    }
    url = payload["@odata.nextLink"] || null;
  }
  return groups;
}

export async function exchangeEntra(cfg, provider, { code, verifier, redirectUri, nonce, fetchImpl = fetch }) {
  const endpoints = entraEndpoints(cfg, provider.tenantId);
  const body = new URLSearchParams({
    client_id: provider.clientId,
    client_secret: provider.clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
    code_verifier: verifier,
    scope: "openid profile email User.Read GroupMember.Read.All",
  });
  const tokenRes = await fetchImpl(endpoints.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!tokenRes.ok) return null;
  const tokens = await tokenRes.json();
  if (nonce) {
    const payload = decodeJwtPayload(tokens.id_token);
    if (!payload?.nonce || payload.nonce !== nonce) return null;
  }
  const access = tokens.access_token;
  if (!access) return null;
  const meRes = await fetchImpl(`${cfg.graphBase}/v1.0/me`, { headers: { Authorization: `Bearer ${access}` } });
  if (!meRes.ok) return null;
  const me = await meRes.json();
  const upn = String(me.userPrincipalName || "").trim().toLowerCase();
  if (!upn) return null;
  const groups = await fetchGraphGroups(cfg, access, fetchImpl);
  const email = String(me.mail || upn).toLowerCase();
  return {
    provider: "entra",
    subject: upn,
    login: upn,
    display: String(me.displayName || upn),
    email,
    domain: upn.includes("@") ? upn.split("@").pop() : "",
    groups,
    teams: [],
  };
}

export function decodeJwtPayload(token) {
  try {
    const part = String(token).split(".")[1];
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

export async function loadOidcDiscovery(issuer, fetchImpl = fetch) {
  const url = issuer.replace(/\/$/, "") + "/.well-known/openid-configuration";
  const res = await fetchImpl(url);
  if (!res.ok) return null;
  return res.json();
}
