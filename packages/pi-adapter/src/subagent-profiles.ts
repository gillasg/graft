import { Type } from "typebox";
import { defineTool, type InlineExtension } from "@earendil-works/pi-coding-agent";

// Subagent profiles for threads a chat hands work to. `light` is the fast, cheap tier for quick
// extraction, classification and search; `main` is the full tier for hard reasoning. The
// `file_search_specialist` runs on the light tier with read and search tools only: no write, edit,
// shell or browser tool ever reaches it. notify_parent lets a subagent report milestones and its
// result back to the chat that started it.

export type SubagentProfileName = "light" | "main" | "file_search_specialist";
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export interface SubagentProfile {
  name: SubagentProfileName;
  tier: "light" | "main";
  /** Thinking used when the caller does not set one; undefined keeps the chat default. */
  thinking: ThinkingLevel | undefined;
  /** Tool names the profile may use; undefined allows the chat's whole set. */
  tools: readonly string[] | undefined;
  readOnly: boolean;
}

/** Tools a read-only profile may use: reading and searching files, and reporting back. */
export const READ_ONLY_TOOLS: readonly string[] = [
  "read",
  "grep",
  "find",
  "ls",
  "notify_parent",
] as const;

/** Tools that change files, run commands or act on the outside world; never read-only. */
const MUTATING = /^(write|edit|bash|browser|site_|create_|send_|fork_|set_|ask_user|extract)/;

export const SUBAGENT_PROFILES: Readonly<Record<SubagentProfileName, SubagentProfile>> = {
  light: { name: "light", tier: "light", thinking: "minimal", tools: undefined, readOnly: false },
  main: { name: "main", tier: "main", thinking: undefined, tools: undefined, readOnly: false },
  file_search_specialist: {
    name: "file_search_specialist",
    tier: "light",
    thinking: "low",
    tools: READ_ONLY_TOOLS,
    readOnly: true,
  },
};

export function isSubagentProfileName(value: unknown): value is SubagentProfileName {
  return typeof value === "string" && Object.hasOwn(SUBAGENT_PROFILES, value);
}

export interface ResolvedSubagent {
  profile: SubagentProfileName;
  tier: "light" | "main";
  model: string | undefined;
  thinking: ThinkingLevel | undefined;
  tools: readonly string[] | undefined;
}

/**
 * The model and thinking a new subagent runs with. An explicit model or thinking level wins; else
 * the light tier takes `lightModel` (when one is configured) and the profile's thinking level.
 */
export function resolveSubagentProfile(
  name: unknown,
  choice: { model?: string | undefined; thinking?: string | undefined; lightModel?: string } = {},
): ResolvedSubagent {
  const profile = isSubagentProfileName(name) ? SUBAGENT_PROFILES[name] : SUBAGENT_PROFILES.main;
  if (name !== undefined && !isSubagentProfileName(name))
    throw new Error(`Unknown subagent profile '${String(name)}'.`);
  const model = choice.model || (profile.tier === "light" ? choice.lightModel : undefined);
  const thinking = (choice.thinking as ThinkingLevel | undefined) || profile.thinking;
  return { profile: profile.name, tier: profile.tier, model, thinking, tools: profile.tools };
}

/** The tools a profile keeps. A read-only profile never keeps a tool that writes or runs code. */
export function restrictToolsForProfile<T extends { name: string }>(
  tools: readonly T[],
  name: SubagentProfileName,
): T[] {
  const profile = SUBAGENT_PROFILES[name];
  const allowed = profile.tools ? new Set(profile.tools) : undefined;
  return tools.filter((tool) => {
    if (allowed && !allowed.has(tool.name)) return false;
    return !(profile.readOnly && MUTATING.test(tool.name));
  });
}

export const PROFILE_TOOL_REFUSAL = "BLOCKED: this subagent profile is read-only";

/** Whether a profile may call a tool; a read-only profile refuses anything that could change state. */
export function profileAllowsTool(name: SubagentProfileName, toolName: string): boolean {
  return restrictToolsForProfile([{ name: toolName }], name).length === 1;
}

/** Kernel guard: a call to a tool outside the profile is refused, whatever the prompt says. */
export function subagentProfileGuard(name: SubagentProfileName): InlineExtension {
  return {
    name: "subagent-profile-guard",
    factory: (pi) => {
      pi.on("tool_call", (event) =>
        profileAllowsTool(name, event.toolName)
          ? undefined
          : { block: true, reason: `${PROFILE_TOOL_REFUSAL} (${name}): ${event.toolName}` },
      );
    },
  };
}

export interface ParentNotice {
  kind: "progress" | "milestone" | "result" | "error";
  message: string;
  data?: unknown;
}

/** Where a subagent's notices go: the daemon routes them to the parent chat. */
export interface ParentNotifier {
  notify(chatId: string, toolCallId: string, notice: ParentNotice): Promise<string>;
}

const noticeParameters = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("progress"),
      Type.Literal("milestone"),
      Type.Literal("result"),
      Type.Literal("error"),
    ]),
    message: Type.String({ minLength: 1, maxLength: 2000 }),
    data: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
);

const MAX_NOTICE_DATA = 64 * 1024;

export function createNotifyParentTool(
  chatId: string,
  notifier?: ParentNotifier,
): ReturnType<typeof defineTool> {
  return defineTool({
    name: "notify_parent",
    label: "notify parent",
    description: "Report progress or your result to the parent chat.",
    parameters: noticeParameters,
    execute: async (toolCallId, input) => {
      const notice = input as ParentNotice;
      const size = notice.data === undefined ? 0 : JSON.stringify(notice.data).length;
      const text =
        size > MAX_NOTICE_DATA
          ? JSON.stringify({ error: "NOTICE_TOO_LARGE", limit: MAX_NOTICE_DATA })
          : notifier
            ? await notifier.notify(chatId, toolCallId, notice)
            : JSON.stringify({ error: "NO_PARENT" });
      return { content: [{ type: "text", text }], details: undefined };
    },
  });
}
