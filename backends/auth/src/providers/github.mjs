/** Port of botz-mcp GitHubSSO + analysis.botz.ai GitHub OAuth + studio PKCE. */

function nextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of String(linkHeader).split(",")) {
    if (part.includes('rel="next"')) {
      const start = part.indexOf("<");
      const end = part.indexOf(">");
      if (start !== -1 && end !== -1) return part.slice(start + 1, end);
    }
  }
  return null;
}

export function githubAuthorizeUrl(cfg, { state, challenge, nonce, redirectUri }) {
  const params = new URLSearchParams({
    client_id: cfg.githubClientId,
    redirect_uri: redirectUri,
    scope: "read:user read:org user:email",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  if (nonce) params.set("nonce", nonce);
  return `${cfg.githubOauthBase}/login/oauth/authorize?${params}`;
}

export async function exchangeGitHub(cfg, { code, verifier, redirectUri, fetchImpl = fetch }) {
  const tokenRes = await fetchImpl(`${cfg.githubOauthBase}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: cfg.githubClientId,
      client_secret: cfg.githubClientSecret,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  if (!tokenRes.ok) return null;
  const tokenJson = await tokenRes.json();
  const token = tokenJson.access_token;
  if (!token) return null;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  const userRes = await fetchImpl(`${cfg.githubApiBase}/user`, { headers });
  if (!userRes.ok) return null;
  const user = await userRes.json();
  const login = String(user.login || "").trim();
  if (!login) return null;
  let email = String(user.email || "").trim();
  if (!email) {
    const emailsRes = await fetchImpl(`${cfg.githubApiBase}/user/emails`, { headers });
    if (emailsRes.ok) {
      const emails = await emailsRes.json();
      const primary = (emails || []).find((row) => row.primary && row.verified) || (emails || []).find((row) => row.verified);
      email = primary?.email || "";
    }
  }
  const teams = [];
  let url = `${cfg.githubApiBase}/user/teams`;
  while (url) {
    const teamsRes = await fetchImpl(url, { headers });
    if (!teamsRes.ok) break;
    for (const team of await teamsRes.json()) {
      if (team?.slug && team?.organization?.login) teams.push(`${team.organization.login}/${team.slug}`);
    }
    url = nextLink(teamsRes.headers.get("link"));
  }
  if (cfg.githubAllowedOrg) {
    const memberRes = await fetchImpl(
      `${cfg.githubApiBase}/orgs/${encodeURIComponent(cfg.githubAllowedOrg)}/members/${encodeURIComponent(login)}`,
      { headers, redirect: "manual" },
    );
    if (memberRes.status !== 204) return null;
  }
  return {
    provider: "github",
    subject: login,
    login,
    display: String(user.name || login),
    email: email.toLowerCase(),
    domain: email.includes("@") ? email.split("@").pop().toLowerCase() : "",
    teams,
    groups: teams,
    githubId: user.id,
  };
}
