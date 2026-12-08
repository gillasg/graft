import { Type, type TSchema } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { createNotifyParentTool } from "./subagent-profiles.js";

export interface ThreadToolHost {
  execute(chatId: string, toolCallId: string, toolName: string, input: unknown): Promise<string>;
  /** The chat that created this thread; only such threads get notify_parent. */
  parentOf?(chatId: string): string | undefined;
}

const createParameters = Type.Object(
  {
    title: Type.String({ minLength: 1, maxLength: 120 }),
    idempotencyKey: Type.String({ minLength: 1, maxLength: 160 }),
    model: Type.Optional(
      Type.String({
        maxLength: 200,
        description: "provider/id (default: the chat's). A cheaper one suits bulk work.",
      }),
    ),
    thinking: Type.Optional(
      Type.Union(
        ["off", "minimal", "low", "medium", "high", "xhigh"].map((level) => Type.Literal(level)),
      ),
    ),
    profile: Type.Optional(
      Type.Union(["light", "main", "file_search_specialist"].map((name) => Type.Literal(name))),
    ),
  },
  { additionalProperties: false },
);
const listParameters = Type.Object({}, { additionalProperties: false });
const sendParameters = Type.Object(
  {
    threadId: Type.String({ format: "uuid" }),
    message: Type.String({ minLength: 1, maxLength: 20_000 }),
    mode: Type.Optional(Type.Union([Type.Literal("followUp"), Type.Literal("steer")])),
    inReplyTo: Type.Optional(Type.String({ format: "uuid" })),
    idempotencyKey: Type.String({ minLength: 1, maxLength: 160 }),
  },
  { additionalProperties: false },
);
const readParameters = Type.Object(
  {
    threadId: Type.String({ format: "uuid" }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  { additionalProperties: false },
);
const waitParameters = Type.Object(
  {
    deliveries: Type.Array(
      Type.Object(
        {
          threadId: Type.String({ format: "uuid" }),
          deliveryId: Type.String({ format: "uuid" }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 8 },
    ),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 120_000 })),
  },
  { additionalProperties: false },
);
const forkParameters = Type.Object(
  {
    threadId: Type.String({ format: "uuid" }),
    entryId: Type.String({ minLength: 1, maxLength: 160 }),
    title: Type.String({ minLength: 1, maxLength: 120 }),
    idempotencyKey: Type.String({ minLength: 1, maxLength: 160 }),
  },
  { additionalProperties: false },
);
const titleParameters = Type.Object(
  {
    threadId: Type.String({ format: "uuid" }),
    title: Type.String({ minLength: 1, maxLength: 120 }),
  },
  { additionalProperties: false },
);

export function createThreadTools(
  chatId: string,
  host?: ThreadToolHost,
): ReturnType<typeof defineTool>[] {
  return [
    tool(
      chatId,
      host,
      "create_thread",
      "Create a chat thread (own model, thinking or profile) to hand off work; steer it with send_message_to_thread.",
      createParameters,
    ),
    tool(chatId, host, "list_threads", "List chat threads.", listParameters),
    tool(
      chatId,
      host,
      "send_message_to_thread",
      "Send a message to another chat thread.",
      sendParameters,
    ),
    tool(chatId, host, "read_thread", "Read a chat thread's recent transcript.", readParameters),
    tool(chatId, host, "wait_threads", "Wait for thread deliveries to settle.", waitParameters),
    tool(chatId, host, "fork_thread", "Fork a thread at a transcript entry.", forkParameters),
    tool(chatId, host, "set_thread_title", "Change the title of a chat thread.", titleParameters),
    ...(host?.parentOf?.(chatId)
      ? [
          createNotifyParentTool(chatId, {
            notify: (id, toolCallId, notice) =>
              host.execute(id, toolCallId, "notify_parent", notice),
          }),
        ]
      : []),
  ];
}

function tool(
  chatId: string,
  host: ThreadToolHost | undefined,
  name: string,
  description: string,
  parameters: TSchema,
): ReturnType<typeof defineTool> {
  return defineTool({
    name,
    label: name.replaceAll("_", " "),
    description,
    parameters,
    execute: async (toolCallId, input) => {
      const result = host
        ? await host.execute(chatId, toolCallId, name, input)
        : JSON.stringify({ error: "THREAD_COORDINATION_OFFLINE" });
      return { content: [{ type: "text", text: result }], details: undefined };
    },
  });
}
