import type { DaemonUiResponse } from "@graft/protocol";
import type { SignInChange, SignInState } from "@graft/ui";
import type { UiClient } from "./ui-client-core.js";

// Manage → Sign-in: Agent Accounts and Agent Inbox live behind the daemon. The page
// reads them when it opens and sends each change; the answer is always the whole, secret-free
// state. A typed password leaves the page in that one request and is not kept here.

export class HomeSignIn {
  state: SignInState | null = null;
  private loaded = false;

  constructor(
    private readonly options: {
      client(): UiClient | undefined;
      onChange(): void;
      onError(message: string): void;
    },
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    await this.send({ action: "read" });
  }

  async send(payload: SignInChange): Promise<void> {
    const client = this.options.client();
    if (!client) return;
    try {
      const requestId = crypto.randomUUID();
      const after = client.send({
        kind: "command",
        requestId,
        operation: "settings.sign-in",
        payload,
      });
      const response = await client.waitFor(
        (message) => isCommandResponse(message, requestId),
        after,
      );
      if (response.kind === "command.failed") throw new Error(response.message);
      if (response.kind !== "command.completed" || response.result.kind !== "settings.sign-in")
        throw new Error("Unexpected sign-in answer.");
      const { oauth, ...state } = response.result;
      this.state = state;
      this.options.onChange();
      if (oauth) await this.#finishOAuth(oauth);
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : String(error));
    }
  }

  /** OAuth: the provider's sign-in opens in a tab; the daemon waits for it to come back. */
  async #finishOAuth(oauth: { flowId: string; authUrl: string }): Promise<void> {
    if (!/^https:\/\//.test(oauth.authUrl)) return;
    openTab(oauth.authUrl);
    await this.send({ action: "inbox_oauth_finish", flowId: oauth.flowId });
  }
}

function openTab(url: string): void {
  void chrome.tabs.create({ url });
}

function isCommandResponse(
  message: DaemonUiResponse,
  requestId: string,
): message is Extract<DaemonUiResponse, { kind: "command.completed" | "command.failed" }> {
  return (
    (message.kind === "command.completed" || message.kind === "command.failed") &&
    message.requestId === requestId
  );
}
