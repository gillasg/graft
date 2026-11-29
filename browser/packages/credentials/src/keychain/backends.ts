// How each operating system's keychain is driven by its own built-in tool. Every builder is a
// pure function (command, arguments, stdin) so the exact calls are tested on any machine.
//
// - macOS: `security` (the login keychain). Writes go through `security -i`, which reads the
//   command from stdin, so the secret never appears in a process listing.
// - Linux: `secret-tool` (libsecret, the Secret Service: GNOME Keyring, KWallet). It reads the
//   secret from stdin by itself.
// - Windows: PowerShell with DPAPI (`ProtectedData`, CurrentUser scope): the secret arrives on
//   stdin, is encrypted for this Windows user only, and is kept as ciphertext in Graft's data
//   folder. No module, no native addon.

export type KeychainPlatform = "darwin" | "linux" | "win32";

export interface KeychainCall {
  command: string;
  args: string[];
  input?: string;
}

export interface KeychainItem {
  service: string;
  account: string;
}

/**
 * Both `secret-tool store` (which rewrites backslash escapes such as `\s` from a pipe) and macOS
 * `security` (`-i` splits commands on newlines; `find-generic-password -w` switches to hex output
 * for non-ASCII UTF-8 or newlines) corrupt raw secrets. Encoding to pure ASCII base64 behind this
 * marker makes round-trips lossless on both OSes while reading legacy pre-marker values as-is.
 */
export const KEYCHAIN_B64 = "graft-b64:";
export const LINUX_B64 = KEYCHAIN_B64;

export function linuxEncode(secret: string): string {
  return KEYCHAIN_B64 + Buffer.from(secret, "utf8").toString("base64");
}

export function linuxDecode(stored: string): string {
  return stored.startsWith(KEYCHAIN_B64)
    ? Buffer.from(stored.slice(KEYCHAIN_B64.length), "base64").toString("utf8")
    : stored;
}

/** macOS `security -i` takes double-quoted words: a backslash or quote inside is escaped. */
export function quoteSecurity(value: string): string {
  return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

export function macSet(item: KeychainItem, secret: string): KeychainCall {
  const words = [
    "add-generic-password",
    "-U",
    "-s",
    item.service,
    "-a",
    item.account,
    "-w",
    linuxEncode(secret),
  ];
  return { command: "security", args: ["-i"], input: words.map(quoteSecurity).join(" ") + "\n" };
}

export function macGet(item: KeychainItem): KeychainCall {
  return {
    command: "security",
    args: ["find-generic-password", "-s", item.service, "-a", item.account, "-w"],
  };
}

export function macDelete(item: KeychainItem): KeychainCall {
  return {
    command: "security",
    args: ["delete-generic-password", "-s", item.service, "-a", item.account],
  };
}

export const macProbe: KeychainCall = { command: "security", args: ["default-keychain"] };

export function linuxSet(item: KeychainItem, secret: string, label: string): KeychainCall {
  return {
    command: "secret-tool",
    args: ["store", "--label=" + label, "service", item.service, "account", item.account],
    input: linuxEncode(secret),
  };
}

export function linuxGet(item: KeychainItem): KeychainCall {
  return {
    command: "secret-tool",
    args: ["lookup", "service", item.service, "account", item.account],
  };
}

export function linuxDelete(item: KeychainItem): KeychainCall {
  return {
    command: "secret-tool",
    args: ["clear", "service", item.service, "account", item.account],
  };
}

/** A lookup of an item that never exists: exit 1 with no error text means the service answers. */
export const linuxProbe: KeychainCall = linuxGet({
  service: "graft-keychain-probe",
  account: "probe",
});

const POWERSHELL = ["-NoProfile", "-NonInteractive", "-Command"];
const DPAPI = "Add-Type -AssemblyName System.Security;";
const SCOPE = "[System.Security.Cryptography.DataProtectionScope]::CurrentUser";

/** Plain text on stdin → base64 DPAPI ciphertext on stdout (this Windows user only). */
export function windowsProtect(secret: string, entropy: string): KeychainCall {
  const script =
    DPAPI +
    "$in=[Console]::In.ReadToEnd();" +
    "$b=[Text.Encoding]::UTF8.GetBytes($in);" +
    `$e=[Text.Encoding]::UTF8.GetBytes(${psString(entropy)});` +
    `[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Protect($b,$e,${SCOPE}))`;
  return { command: "powershell.exe", args: [...POWERSHELL, script], input: secret };
}

/** Base64 DPAPI ciphertext on stdin → plain text on stdout. */
export function windowsUnprotect(cipher: string, entropy: string): KeychainCall {
  const script =
    DPAPI +
    "$in=[Console]::In.ReadToEnd().Trim();" +
    `$e=[Text.Encoding]::UTF8.GetBytes(${psString(entropy)});` +
    `$p=[System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in),$e,${SCOPE});` +
    "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($p))";
  return { command: "powershell.exe", args: [...POWERSHELL, script], input: cipher };
}

export const windowsProbe: KeychainCall = {
  command: "powershell.exe",
  args: [...POWERSHELL, DPAPI + "[Console]::Out.Write('ok')"],
};

/** A PowerShell single-quoted literal: a quote inside is doubled. */
export function psString(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}

/** `security find-generic-password -w` prints the secret and a newline. */
export function parseMacSecret(stdout: string): string {
  return linuxDecode(stdout.replace(/\r?\n$/, ""));
}

const UNAVAILABLE =
  /dbus|d-bus|secret service|org\.freedesktop\.secrets|no such interface|cannot autolaunch|not provided by any \.service|keyring|no keychain|could not be found in the keychain search list/i;

/** Error text that says the keychain itself is not reachable (not just that an item is absent). */
export function saysUnavailable(stderr: string): boolean {
  return UNAVAILABLE.test(stderr);
}
