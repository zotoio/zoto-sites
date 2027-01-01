import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

export function pkceChallengeS256(verifier) {
  return b64url(createHash("sha256").update(verifier).digest());
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function keyFromSecret(secret, label) {
  return Buffer.from(hkdfSync("sha256", secret, "auth.botz.ai", label, 32));
}

export function seal(secret, label, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFromSecret(secret, label), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url")).join(".");
}

export function unseal(secret, label, sealed) {
  try {
    const [iv, tag, data] = String(sealed || "").split(".").map((part) => Buffer.from(part, "base64url"));
    if (!iv || !tag || !data) return null;
    const decipher = createDecipheriv("aes-256-gcm", keyFromSecret(secret, label), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
  } catch {
    return null;
  }
}

export function signCookie(secret, label, value) {
  const mac = createHmac("sha256", keyFromSecret(secret, label)).update(value).digest("base64url");
  return `${value}.${mac}`;
}

export function verifyCookie(secret, label, signed) {
  const raw = String(signed || "");
  const idx = raw.lastIndexOf(".");
  if (idx < 1) return null;
  const value = raw.slice(0, idx);
  const mac = raw.slice(idx + 1);
  const expected = createHmac("sha256", keyFromSecret(secret, label)).update(value).digest("base64url");
  return safeEqual(mac, expected) ? value : null;
}

export function encryptSecret(secretsKeyHex, plaintext) {
  const key = Buffer.from(secretsKeyHex, "hex");
  if (key.length !== 32) throw new Error("AUTH_SECRETS_KEY must be 32 bytes hex");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url")).join(".");
}

export function decryptSecret(secretsKeyHex, sealed) {
  const key = Buffer.from(secretsKeyHex, "hex");
  const [iv, tag, data] = String(sealed || "").split(".").map((part) => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function maskSecret() {
  return "••••••••••••";
}

export function loadOrCreateJwtKey(cfg) {
  if (cfg.jwtPrivateKey) {
    return createPrivateKey(cfg.jwtPrivateKey);
  }
  mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  const path = join(cfg.dataDir, "jwt-private.pem");
  if (!existsSync(path)) {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  }
  return createPrivateKey(readFileSync(path, "utf8"));
}

export function publicJwk(privateKey) {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  return { ...jwk, kid: "auth-botz-ai-1", use: "sig", alg: "RS256" };
}

function jsonB64(obj) {
  return b64url(Buffer.from(JSON.stringify(obj)));
}

export function signJwt(privateKey, claims) {
  const header = jsonB64({ alg: "RS256", typ: "JWT", kid: "auth-botz-ai-1" });
  const payload = jsonB64(claims);
  const data = `${header}.${payload}`;
  const sig = createSign("RSA-SHA256").update(data).end().sign(privateKey);
  return `${data}.${b64url(sig)}`;
}

export function verifyJwt(privateKey, token) {
  try {
    const [header, payload, sig] = String(token || "").split(".");
    if (!header || !payload || !sig) return null;
    const ok = createVerify("RSA-SHA256").update(`${header}.${payload}`).end().verify(createPublicKey(privateKey), Buffer.from(sig, "base64url"));
    if (!ok) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (claims.exp && claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}
