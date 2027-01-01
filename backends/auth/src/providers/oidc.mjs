/** Generic OIDC authorization-code + PKCE, covering Google and other issuers. */

import { decodeJwtPayload, loadOidcDiscovery } from "./entra.mjs";

export async function oidcAuthorizeUrl(provider, { state, nonce, challenge, redirectUri, fetchImpl = fetch }) {
  const disco = provider.discovery || (await loadOidcDiscovery(provider.issuer, fetchImpl));
  if (!disco?.authorization_endpoint) return null;
  const params = new URLSearchParams({
    client_id: provider.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: provider.scope || "openid profile email",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${disco.authorization_endpoint}?${params}`;
}

export async function exchangeOidc(provider, { code, verifier, redirectUri, nonce, fetchImpl = fetch }) {
  const disco = provider.discovery || (await loadOidcDiscovery(provider.issuer, fetchImpl));
  if (!disco?.token_endpoint) return null;
  const body = new URLSearchParams({
    client_id: provider.clientId,
    client_secret: provider.clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
    code_verifier: verifier,
  });
  const tokenRes = await fetchImpl(disco.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!tokenRes.ok) return null;
  const tokens = await tokenRes.json();
  const id = tokens.id_token ? decodeJwtPayload(tokens.id_token) : null;
  if (nonce && (!id?.nonce || id.nonce !== nonce)) return null;
  let info = id || {};
  if (disco.userinfo_endpoint && tokens.access_token) {
    const infoRes = await fetchImpl(disco.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (infoRes.ok) info = { ...info, ...(await infoRes.json()) };
  }
  const email = String(info.email || "").trim().toLowerCase();
  const subject = String(info.sub || email);
  if (!subject) return null;
  const groups = []
    .concat(info.groups || [])
    .concat(info.roles || [])
    .map(String);
  return {
    provider: "oidc",
    subject,
    login: email || subject,
    display: String(info.name || email || subject),
    email,
    domain: String(info.hd || (email.includes("@") ? email.split("@").pop() : "")).toLowerCase(),
    groups,
    teams: [],
  };
}
