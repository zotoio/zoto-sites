import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthApp } from "../src/app.mjs";
import { pkceChallengeS256, randomToken } from "../src/crypto.mjs";

export async function startTestApp(overrides = {}) {
  const dataDir = overrides.dataDir || mkdtempSync(join(tmpdir(), "auth-botz-"));
  const app = createAuthApp({
    dataDir,
    demo: true,
    port: 0,
    host: "127.0.0.1",
    publicOrigin: "http://127.0.0.1",
    sessionSecret: "test-session-secret-test-session-secret",
    secretsKey: "22".repeat(32),
    cookieSecure: false,
    cookieDomain: "",
    mockProviders: true,
    ...overrides,
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address();
  const origin = `http://127.0.0.1:${port}`;
  app.cfg.publicOrigin = origin;
  return {
    app,
    origin,
    dataDir,
    async close() {
      app.server.closeAllConnections?.();
      await new Promise((resolve) => app.server.close(resolve));
    },
  };
}

export async function withApp(overrides, fn) {
  const ctx = await startTestApp(overrides);
  try {
    return await fn(ctx);
  } finally {
    await ctx.close();
  }
}

export function cookieJar() {
  const jar = new Map();
  return {
    store(res) {
      const raw = res.headers.getSetCookie?.() || [];
      for (const line of raw) {
        const [pair] = line.split(";");
        const eq = pair.indexOf("=");
        jar.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
    },
    header() {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set(name, value) {
      jar.set(name, value);
    },
    get(name) {
      return jar.get(name);
    },
  };
}

export async function req(origin, path, { method = "GET", body, headers = {}, jar, redirect = "manual" } = {}) {
  const res = await fetch(origin + path, {
    method,
    redirect,
    headers: {
      ...(jar ? { cookie: jar.header() } : {}),
      ...(body && typeof body === "object" && !(body instanceof URLSearchParams)
        ? { "content-type": "application/x-www-form-urlencoded" }
        : {}),
      ...headers,
    },
    body: body instanceof URLSearchParams ? body : body && typeof body === "object" ? new URLSearchParams(body) : body,
  });
  jar?.store(res);
  return res;
}

export function pkcePair() {
  const verifier = randomToken(32);
  return { verifier, challenge: pkceChallengeS256(verifier) };
}
