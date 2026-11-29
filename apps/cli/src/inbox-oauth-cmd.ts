import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import {
  buildAuthUrl,
  createPkcePair,
  createState,
  exchangeOAuthCode,
  extractCodeFromRedirect,
  isOAuthProvider,
  parseGoogleClientJson,
  startLoopbackCallback,
  type InboxPreset,
  type OAuthClient,
  type OAuthProvider,
  type OAuthTokens,
} from "@browserkit/credentials";
import { flag, has, type Args } from "browserkit/dist/args.js";

// `graft inbox connect <address> --oauth`: sign in with Google or Microsoft instead of an App
// Password. The browser comes back to a one-shot server on 127.0.0.1; on a remote or headless
// machine, paste the address the browser ended on (or just the code) instead. `--redirect-url`
// fixes the loopback port for an OAuth client that registered an exact redirect address. Tokens go straight
// into the OS keychain and are never printed.

const ENV: Record<OAuthProvider, { id: string; secret: string }> = {
  google: { id: "GRAFT_GOOGLE_OAUTH_CLIENT_ID", secret: "GRAFT_GOOGLE_OAUTH_CLIENT_SECRET" },
  microsoft: {
    id: "GRAFT_MICROSOFT_OAUTH_CLIENT_ID",
    secret: "GRAFT_MICROSOFT_OAUTH_CLIENT_SECRET",
  },
};

export function oauthProvider(args: Args, preset: InboxPreset): OAuthProvider {
  const given = flag(args, "provider") ?? (preset === "outlook" ? "microsoft" : "google");
  if (!isOAuthProvider(given)) throw new Error("--provider is google or microsoft");
  return given;
}

export async function oauthClient(args: Args, provider: OAuthProvider): Promise<OAuthClient> {
  const file = flag(args, "client-file");
  if (file) return parseGoogleClientJson(await readFile(file, "utf8"));
  const clientId = flag(args, "client-id") ?? process.env[ENV[provider].id];
  if (!clientId)
    throw new Error(
      `OAUTH_CLIENT_MISSING: give --client-id, --client-file or set ${ENV[provider].id}`,
    );
  const clientSecret = process.env[ENV[provider].secret];
  return { clientId, ...(clientSecret ? { clientSecret } : {}) };
}

function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  execFile(command, args, { windowsHide: true }, () => undefined).unref?.();
}

/** The first non-empty line typed or piped in; never settles on an empty stdin. */
function pastedLine(): { line: Promise<string>; stop(): void } {
  const reader = createInterface({ input: process.stdin });
  const line = new Promise<string>((resolve) => {
    reader.on("line", (text) => {
      if (text.trim()) resolve(text.trim());
    });
  });
  return { line, stop: () => reader.close() };
}

async function receiveCode(
  state: string,
  callback: { waitForCode(ms?: number): Promise<string> },
): Promise<string> {
  const paste = pastedLine();
  try {
    return await Promise.race([
      callback.waitForCode(),
      paste.line.then((text) => extractCodeFromRedirect(text, state)),
    ]);
  } finally {
    paste.stop();
  }
}

/** `--redirect-url http://127.0.0.1:<port>/callback`: a fixed port, for clients that register one. */
function loopbackPort(value: string | undefined): { port?: number } {
  if (!value) return {};
  const url = new URL(value);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
    throw new Error("--redirect-url must be http://127.0.0.1:<port>/callback");
  return { port: Number(url.port) };
}

export async function runOAuthFlow(
  args: Args,
  address: string,
  provider: OAuthProvider,
  client: OAuthClient,
): Promise<OAuthTokens> {
  const pkce = createPkcePair();
  const state = createState();
  const callback = await startLoopbackCallback(state, loopbackPort(flag(args, "redirect-url")));
  try {
    const url = buildAuthUrl({
      provider,
      clientId: client.clientId,
      redirectUri: callback.redirectUri,
      challenge: pkce.challenge,
      state,
      loginHint: address,
    });
    process.stderr.write(
      `Sign in to ${address} in your browser:\n\n  ${url}\n\n` +
        "On another machine? Sign in there, then paste the address the browser ended on (or the code) here.\n",
    );
    if (!has(args, "no-open")) openBrowser(url);
    const code = await receiveCode(state, callback);
    return await exchangeOAuthCode({
      provider,
      client,
      code,
      verifier: pkce.verifier,
      redirectUri: callback.redirectUri,
    });
  } finally {
    callback.close();
  }
}
