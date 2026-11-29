import { randomUUID } from "node:crypto";
import {
  buildAuthUrl,
  createPkcePair,
  createState,
  exchangeOAuthCode,
  isOAuthProvider,
  startLoopbackCallback,
  type AgentInbox,
  type ConnectOAuthInput,
  type LoopbackCallback,
  type OAuthClient,
  type OAuthProvider,
} from "@browserkit/credentials";

// OAuth sign-in for the Agent Inbox from Manage → Sign-in. `start` opens a one-shot callback on
// 127.0.0.1 and hands the page the provider's sign-in address; `finish` waits for the browser to
// come back, swaps the code for tokens and connects the inbox. The client secret and the tokens
// stay in this process and then the OS keychain; nothing here is ever sent back to the page.

type Base = Omit<ConnectOAuthInput, "provider" | "clientId" | "clientSecret" | "tokens">;

interface Flow {
  base: Base;
  provider: OAuthProvider;
  client: OAuthClient;
  verifier: string;
  callback: LoopbackCallback;
  timer: NodeJS.Timeout;
}

const FLOW_MS = 10 * 60_000;
// Under the page's own 10-minute wait for an answer.
const FINISH_MS = 5 * 60_000;
const flows = new Map<string, Flow>();

function drop(flowId: string): void {
  const flow = flows.get(flowId);
  if (!flow) return;
  clearTimeout(flow.timer);
  flow.callback.close();
  flows.delete(flowId);
}

export async function startInboxOAuth(
  input: Base & { provider: string; clientId: string; clientSecret?: string },
): Promise<{ flowId: string; authUrl: string }> {
  if (!isOAuthProvider(input.provider)) throw new Error("INVALID_OAUTH_PROVIDER");
  if (!input.clientId.trim()) throw new Error("OAUTH_CLIENT_MISSING");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.address.trim())) throw new Error("INVALID_ADDRESS");
  const { provider, clientId, clientSecret, ...base } = input;
  const pkce = createPkcePair();
  const state = createState();
  const callback = await startLoopbackCallback(state);
  const flowId = randomUUID();
  const authUrl = buildAuthUrl({
    provider,
    clientId: clientId.trim(),
    redirectUri: callback.redirectUri,
    challenge: pkce.challenge,
    state,
    loginHint: base.address.trim(),
  });
  flows.set(flowId, {
    base,
    provider,
    client: { clientId: clientId.trim(), ...(clientSecret ? { clientSecret } : {}) },
    verifier: pkce.verifier,
    callback,
    timer: setTimeout(() => drop(flowId), FLOW_MS).unref(),
  });
  return { flowId, authUrl };
}

export async function finishInboxOAuth(flowId: string, inbox: AgentInbox): Promise<unknown> {
  const flow = flows.get(flowId);
  if (!flow) throw new Error("OAUTH_FLOW_UNKNOWN");
  try {
    const code = await flow.callback.waitForCode(FINISH_MS);
    const tokens = await exchangeOAuthCode({
      provider: flow.provider,
      client: flow.client,
      code,
      verifier: flow.verifier,
      redirectUri: flow.callback.redirectUri,
    });
    return await inbox.connectOAuth({
      ...flow.base,
      provider: flow.provider,
      clientId: flow.client.clientId,
      ...(flow.client.clientSecret ? { clientSecret: flow.client.clientSecret } : {}),
      tokens,
    });
  } finally {
    drop(flowId);
  }
}
