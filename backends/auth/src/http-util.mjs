import { parseCookies } from "./cookies.mjs";

export function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  const type = headers["Content-Type"] || (typeof body === "string" ? "text/html; charset=utf-8" : "application/json; charset=utf-8");
  res.writeHead(status, { "Cache-Control": "no-store", ...headers, "Content-Type": type });
  res.end(payload);
}

export function redirect(res, location, headers = {}) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store", ...headers });
  res.end();
}

export async function readBody(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const err = new Error("payload_too_large");
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function parseForm(text) {
  const params = new URLSearchParams(text);
  const out = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

export function parseBody(req, text) {
  const type = String(req.headers["content-type"] || "");
  if (type.includes("application/json")) {
    try {
      return JSON.parse(text || "{}");
    } catch {
      return {};
    }
  }
  return parseForm(text);
}

export function cookiesOf(req) {
  return parseCookies(req.headers.cookie);
}

export function originOf(req, cfg) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || (cfg.publicOrigin.startsWith("https") ? "https" : "http");
  if (cfg.publicOrigin) return cfg.publicOrigin;
  return `${proto}://${host}`;
}

export function allowedCliRedirect(uri) {
  try {
    const url = new URL(uri);
    return (
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      Boolean(url.port) &&
      url.pathname === "/callback" &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function clientRedirectOk(store, clientId, redirectUri) {
  if (allowedCliRedirect(redirectUri)) return true;
  const client = store.clients[clientId];
  if (!client) return false;
  return (client.redirect_uris || []).includes(redirectUri);
}
