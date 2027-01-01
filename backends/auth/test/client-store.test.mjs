import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearTokens,
  keychainGet,
  keychainSet,
  loadTokens,
  saveTokens,
} from "../client/store.mjs";

function memorySpawn(store) {
  return (command, args, options = {}) => {
    const key = `${command}:${args.join(" ")}`;
    if (command === "secret-tool" && args[0] === "--help") return { status: 0, stdout: "help", error: null };
    if (command === "security" && args[0] === "help") return { status: 0, stdout: "help", error: null };
    if (command === "secret-tool" && args[0] === "store") {
      store.value = String(options.input || "");
      return { status: 0, stdout: "", error: null };
    }
    if (command === "secret-tool" && args[0] === "lookup") {
      return store.value ? { status: 0, stdout: store.value, error: null } : { status: 1, stdout: "", error: null };
    }
    if (command === "secret-tool" && args[0] === "clear") {
      store.value = "";
      return { status: 0, stdout: "", error: null };
    }
    if (command === "security" && args[0] === "add-generic-password") {
      store.value = args[args.indexOf("-w") + 1];
      return { status: 0, stdout: "", error: null };
    }
    if (command === "security" && args[0] === "find-generic-password") {
      return store.value ? { status: 0, stdout: `${store.value}\n`, error: null } : { status: 44, stdout: "", error: null };
    }
    if (command === "security" && args[0] === "delete-generic-password") {
      store.value = "";
      return { status: 0, stdout: "", error: null };
    }
    if (command === "powershell.exe") {
      const script = args[args.length - 1] || "";
      if (script.includes("exit 0")) return { status: 0, stdout: "", error: null };
      if (script.includes("vault.Add")) {
        const match = script.match(/FromBase64String\('([^']+)'\)/);
        store.value = match ? Buffer.from(match[1], "base64").toString("utf8") : "";
        return { status: 0, stdout: "", error: null };
      }
      if (script.includes("RetrievePassword")) {
        return store.value ? { status: 0, stdout: store.value, error: null } : { status: 1, stdout: "", error: null };
      }
      store.value = "";
      return { status: 0, stdout: "", error: null };
    }
    return { status: 1, stdout: "", stderr: key, error: null };
  };
}

test("file store writes auth.json mode 0600", () => {
  const dir = mkdtempSync(join(tmpdir(), "botz-auth-"));
  const path = join(dir, "auth.json");
  saveTokens({ access_token: "tok" }, path);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).access_token, "tok");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(loadTokens(path).access_token, "tok");
  clearTokens(path);
  assert.equal(loadTokens(path), null);
});

test("Linux secret-service keychain stores and loads tokens", () => {
  const mem = { value: "" };
  const options = { platform: "linux", spawn: memorySpawn(mem), env: { BOTZ_AUTH_TOKEN_STORE: "keychain" } };
  assert.equal(keychainSet({ access_token: "kc" }, options), true);
  assert.equal(keychainGet(options).access_token, "kc");
});

test("macOS and Windows keychain helpers round-trip JSON", () => {
  const mac = { value: "" };
  const macOpts = { platform: "darwin", spawn: memorySpawn(mac) };
  assert.equal(keychainSet({ refresh_token: "r" }, macOpts), true);
  assert.equal(keychainGet(macOpts).refresh_token, "r");

  const win = { value: "" };
  const winOpts = { platform: "win32", spawn: memorySpawn(win) };
  assert.equal(keychainSet({ access_token: "win" }, winOpts), true);
  assert.equal(keychainGet(winOpts).access_token, "win");
});

test("keychain save falls back to the file store when the OS tool fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "botz-auth-"));
  const path = join(dir, "auth.json");
  saveTokens({ access_token: "file" }, path);
  assert.equal(loadTokens(path).access_token, "file");
});

test("BOTZ_AUTH_TOKEN_STORE=file skips the keychain", () => {
  const dir = mkdtempSync(join(tmpdir(), "botz-auth-"));
  const path = join(dir, "nested", "auth.json");
  saveTokens({ access_token: "forced-file" }, path, { env: { BOTZ_AUTH_TOKEN_STORE: "file" } });
  assert.equal(loadTokens(path).access_token, "forced-file");
});
