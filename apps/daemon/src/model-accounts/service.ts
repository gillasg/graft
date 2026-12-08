import { EventEmitter } from "node:events";
import { join } from "node:path";
import type { AuthType, Models, ModelsStore } from "@earendil-works/pi-ai";
import { createGraftModelRuntime, refreshInBackground } from "@graft/pi-adapter";
import {
  availableDecisionModels,
  availableModels,
  providerStatuses,
  suggestDefaultModel,
  type ModelSummary,
  type ProviderStatus,
} from "./catalog.js";
import { FileCredentialStore } from "./credential-store.js";
import { defaultAgentDir } from "./files.js";
import { LoginSession } from "./login-session.js";
import { PiSettings, type ModelChoice } from "./settings.js";

export interface ModelAccountOptions {
  /** Pi's agent directory. Default: `PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
  agentDir?: string;
  /** A custom provider collection. Default: every provider Pi ships, with live catalogs. */
  models?: Models;
  /** Test seam: the model catalog cache file. */
  modelsStore?: ModelsStore;
  /** Test seam: replaces `fetch` for live catalogs. */
  fetch?: typeof fetch;
}

export interface LoginState {
  providers: ProviderStatus[];
  /** Chat models from every connected provider. */
  models: ModelSummary[];
  defaultModel?: ModelChoice;
  /** Decision models (closed-set yes/no, choice and score questions) from connected providers. */
  decisionModels: ModelSummary[];
  decisionModel?: ModelChoice;
}

const FINISHED_SESSION_TTL_MS = 10 * 60_000;

/** Sign-in, sign-out and the default model, for one Pi agent directory. Emits "change". */
export class LoginService extends EventEmitter {
  readonly agentDir: string;
  readonly store: FileCredentialStore;
  readonly settings: PiSettings;
  private readonly runtime: Promise<Models>;
  private readonly sessions = new Map<string, LoginSession>();

  constructor(options: ModelAccountOptions = {}) {
    super();
    this.agentDir = options.agentDir ?? defaultAgentDir();
    this.store = new FileCredentialStore(join(this.agentDir, "auth.json"));
    this.settings = new PiSettings(join(this.agentDir, "settings.json"));
    this.runtime =
      options.models !== undefined
        ? Promise.resolve(options.models)
        : createGraftModelRuntime({
            agentDirectory: this.agentDir,
            ...(options.modelsStore ? { modelsStore: options.modelsStore } : {}),
            ...(options.fetch ? { fetch: options.fetch } : {}),
          });
    // Restoring the cache is quick; the network refresh stays in the background and failures
    // fall back to the cache, then to the built-in list.
    void this.runtime
      .then((models) => refreshInBackground(models, this.agentDir))
      .catch(() => undefined);
  }

  /** The model collection, once the cached catalogs have been restored. */
  models(): Promise<Models> {
    return this.runtime;
  }

  async state(): Promise<LoginState> {
    const models = await this.models();
    const [providers, available, defaultModel, decisionModels, decisionModel] = await Promise.all([
      providerStatuses(models, this.store),
      availableModels(models),
      this.settings.defaultModel(),
      availableDecisionModels(models),
      this.settings.decisionModel(),
    ]);
    return {
      providers,
      models: available,
      decisionModels,
      ...(defaultModel ? { defaultModel } : {}),
      ...(decisionModel ? { decisionModel } : {}),
    };
  }

  /** Starts a provider's sign-in. A sign-in already running for that provider is cancelled. */
  async startLogin(
    providerId: string,
    method: AuthType,
    onAuthUrl?: (url: string) => void,
  ): Promise<LoginSession> {
    const models = await this.models();
    const provider = models.getProvider(providerId);
    const supported = method === "oauth" ? provider?.auth.oauth : provider?.auth.apiKey?.login;
    if (!provider || !supported) throw new LoginError(`${providerId} has no ${method} sign-in`);
    for (const existing of this.sessions.values())
      if (existing.providerId === providerId) existing.cancel();
    const hooks: ConstructorParameters<typeof LoginSession>[2] = {
      onFinish: () => this.finished(session),
    };
    if (onAuthUrl) hooks.onAuthUrl = onAuthUrl;
    const session = new LoginSession(providerId, method, hooks);
    this.sessions.set(session.id, session);
    void session.run(models, await this.settings.deviceId());
    return session;
  }

  session(id: string): LoginSession | undefined {
    return this.sessions.get(id);
  }

  async logout(providerId: string): Promise<void> {
    const models = await this.models();
    if (!models.getProvider(providerId)) throw new LoginError(`Unknown provider ${providerId}`);
    await models.logout(providerId);
    // A default on the provider just signed out would leave chats with nothing to run on.
    await this.ensureDefaultModel().catch(() => undefined);
    this.emit("change");
  }

  async setDefaultModel(choice: ModelChoice | undefined): Promise<void> {
    const models = await this.models();
    if (choice && !models.getModel(choice.provider, choice.model))
      throw new LoginError(`Unknown model ${choice.provider}/${choice.model}`);
    await this.settings.setDefaultModel(choice);
    this.emit("change");
  }

  async setDecisionModel(choice: ModelChoice | undefined): Promise<void> {
    const models = await this.models();
    if (choice && !models.getModelOfType("classifier", choice.provider, choice.model))
      throw new LoginError(`Unknown decision model ${choice.provider}/${choice.model}`);
    await this.settings.setDecisionModel(choice);
    this.emit("change");
  }

  /**
   * Picks a default model when there is none, or when the saved one is no longer available (its
   * provider was signed out), so chats, the CLI and other extensions work right after a sign-in.
   * Returns the new choice, or undefined when the current one stands.
   */
  async ensureDefaultModel(preferProvider?: string): Promise<ModelChoice | undefined> {
    const models = await this.models();
    const available = await models.getAvailable().catch(() => []);
    const current = await this.settings.defaultModel();
    if (
      current &&
      available.some((model) => model.provider === current.provider && model.id === current.model)
    )
      return undefined;
    const choice = suggestDefaultModel(available, preferProvider);
    if (choice) await this.settings.setDefaultModel(choice);
    return choice;
  }

  /** Cancels every running sign-in. */
  close(): void {
    for (const session of this.sessions.values()) session.cancel();
  }

  private finished(session: LoginSession): void {
    setTimeout(() => this.sessions.delete(session.id), FINISHED_SESSION_TTL_MS).unref();
    if (session.state !== "done") return void this.emit("change");
    void this.ensureDefaultModel(session.providerId)
      .catch(() => undefined)
      .then(() => {
        this.emit("change");
        this.emit("connected", session.providerId);
      });
  }
}

/** A request the caller can fix (unknown provider, unsupported method, unknown model). */
export class LoginError extends Error {}
