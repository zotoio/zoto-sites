/**
 * Token persistence for the shared Botz CLI client.
 * Prefer the OS keychain (service: botz-auth). Fall back to ~/.config/botz/auth.json mode 0600.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const KEYCHAIN_SERVICE = "botz-auth";
export const KEYCHAIN_ACCOUNT = "default";

export function tokenPath() {
  return join(homedir(), ".config", "botz", "auth.json");
}

export function tokenStorePreference(env = process.env) {
  const forced = String(env.BOTZ_AUTH_TOKEN_STORE || env.AUTH_TOKEN_STORE || "").toLowerCase();
  if (forced === "file" || forced === "keychain") return forced;
  return "auto";
}

export function fileLoad(path = tokenPath()) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function fileSave(tokens, path = tokenPath()) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(tokens, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function fileClear(path = tokenPath()) {
  if (existsSync(path)) unlinkSync(path);
}

function run(spawn, command, args, options = {}) {
  return spawn(command, args, { encoding: "utf8", ...options });
}

function parsePayload(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function windowsGetScript() {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$vault = New-Object Windows.Security.Credentials.PasswordVault
try {
  $cred = $vault.Retrieve('${KEYCHAIN_SERVICE}', '${KEYCHAIN_ACCOUNT}')
  $cred.RetrievePassword()
  [Console]::Out.Write($cred.Password)
} catch {
  exit 1
}
`;
}

function windowsSetScript(payload) {
  const encoded = Buffer.from(payload, "utf8").toString("base64");
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$vault = New-Object Windows.Security.Credentials.PasswordVault
try { $vault.Remove($vault.Retrieve('${KEYCHAIN_SERVICE}', '${KEYCHAIN_ACCOUNT}')) } catch {}
$secret = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))
$vault.Add((New-Object Windows.Security.Credentials.PasswordCredential('${KEYCHAIN_SERVICE}', '${KEYCHAIN_ACCOUNT}', $secret)))
`;
}

function windowsClearScript() {
  return `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$vault = New-Object Windows.Security.Credentials.PasswordVault
try { $vault.Remove($vault.Retrieve('${KEYCHAIN_SERVICE}', '${KEYCHAIN_ACCOUNT}')) } catch {}
`;
}

export function keychainGet({ platform = process.platform, spawn = spawnSync } = {}) {
  if (platform === "darwin") {
    const result = run(spawn, "security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"]);
    if (result.status !== 0) return null;
    return parsePayload(result.stdout);
  }
  if (platform === "linux") {
    const result = run(spawn, "secret-tool", ["lookup", "service", KEYCHAIN_SERVICE, "account", KEYCHAIN_ACCOUNT]);
    if (result.status !== 0) return null;
    return parsePayload(result.stdout);
  }
  if (platform === "win32") {
    const result = run(spawn, "powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsGetScript()]);
    if (result.status !== 0) return null;
    return parsePayload(result.stdout);
  }
  return null;
}

export function keychainSet(tokens, { platform = process.platform, spawn = spawnSync } = {}) {
  const payload = JSON.stringify(tokens);
  if (platform === "darwin") {
    run(spawn, "security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT], { stdio: "ignore" });
    const result = run(spawn, "security", ["add-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w", payload, "-U"]);
    return result.status === 0;
  }
  if (platform === "linux") {
    const result = run(spawn, "secret-tool", ["store", "--label=Botz CLI auth", "service", KEYCHAIN_SERVICE, "account", KEYCHAIN_ACCOUNT], {
      input: payload,
    });
    return result.status === 0;
  }
  if (platform === "win32") {
    const result = run(spawn, "powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsSetScript(payload)]);
    return result.status === 0;
  }
  return false;
}

export function keychainClear({ platform = process.platform, spawn = spawnSync } = {}) {
  if (platform === "darwin") {
    run(spawn, "security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT], { stdio: "ignore" });
    return;
  }
  if (platform === "linux") {
    run(spawn, "secret-tool", ["clear", "service", KEYCHAIN_SERVICE, "account", KEYCHAIN_ACCOUNT], { stdio: "ignore" });
    return;
  }
  if (platform === "win32") {
    run(spawn, "powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsClearScript()], { stdio: "ignore" });
  }
}

export function keychainAvailable({ platform = process.platform, spawn = spawnSync } = {}) {
  if (platform === "darwin") {
    const result = run(spawn, "security", ["help"]);
    return result.error?.code !== "ENOENT";
  }
  if (platform === "linux") {
    const result = run(spawn, "secret-tool", ["--help"]);
    return result.error?.code !== "ENOENT" && result.status !== null;
  }
  if (platform === "win32") {
    const result = run(spawn, "powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]);
    return result.error?.code !== "ENOENT" && result.status === 0;
  }
  return false;
}

function preferKeychain(options = {}) {
  const preference = tokenStorePreference(options.env || process.env);
  if (preference === "file") return false;
  if (preference === "keychain") return true;
  return keychainAvailable(options);
}

export function loadTokens(path, options = {}) {
  const file = path || tokenPath();
  if (path) return fileLoad(file);
  if (preferKeychain(options)) {
    const fromKeychain = keychainGet(options);
    if (fromKeychain) return fromKeychain;
  }
  return fileLoad(file);
}

export function saveTokens(tokens, path, options = {}) {
  const file = path || tokenPath();
  if (path) {
    fileSave(tokens, file);
    return "file";
  }
  if (preferKeychain(options) && keychainSet(tokens, options)) {
    fileClear(file);
    return "keychain";
  }
  fileSave(tokens, file);
  return "file";
}

export function clearTokens(path, options = {}) {
  const file = path || tokenPath();
  if (!path) keychainClear(options);
  fileClear(file);
}

export function tokenStorageLabel(backend, path = tokenPath(), platform = process.platform) {
  if (backend === "keychain") {
    if (platform === "darwin") return "OS keychain (service: botz-auth)";
    if (platform === "win32") return "Windows Credential Manager (service: botz-auth)";
    return "secret-service keyring (service: botz-auth)";
  }
  return `${path} (mode 0600)`;
}
