// bu.inbox: the Agent Inbox from agent code. The permission tier is enforced by the machine for
// every call; the engine adds the one step the machine cannot: a send is irreversible, so it
// first shows the user exactly who it goes to, the subject and the start of the body, with a
// go-ahead control, and only their "done" lets it through. Agent code cannot set `confirmed`
// itself: it is dropped from every request and only added after the user approved.

type Ask = (request: unknown) => Promise<unknown>;
type Confirm = (request: object) => Promise<unknown>;

const ACTIONS = new Set(["status", "list", "search", "read", "watch", "draft", "send"]);

export function isInboxCall(value: unknown): boolean {
  const inner = (value as { inbox?: { action?: unknown } } | null)?.inbox;
  return Boolean(inner && typeof inner === "object" && ACTIONS.has(String(inner.action)));
}

/** The go-ahead card for one send: To, Subject and the body's first lines. */
export function sendConfirmation(request: { to?: unknown; subject?: unknown; body?: unknown }): {
  message: string;
  kind: "cliff-edge";
  actionLabel: string;
} {
  const to = (Array.isArray(request.to) ? request.to : [request.to]).map(String).filter(Boolean);
  const body = String(request.body ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const preview = body.length > 160 ? body.slice(0, 160) + "…" : body;
  const subject = String(request.subject ?? "").slice(0, 120) || "(no subject)";
  return {
    message: `Send email to ${to.join(", ").slice(0, 160)}? Subject: ${subject}. ${preview}`.slice(
      0,
      500,
    ),
    kind: "cliff-edge",
    actionLabel: "Send email",
  };
}

export async function inboxCall(
  value: { inbox: Record<string, unknown> },
  ask: Ask,
  confirm: Confirm,
): Promise<unknown> {
  const { confirmed: _ignored, target, ...request } = value.inbox;
  void _ignored;
  if (request.action !== "send") return ask({ inbox: request });
  // The tier is checked first, so an inbox that may not send never asks the user anything.
  const status = (await ask({ inbox: { action: "status" } })) as {
    inboxes?: { address: string; allows: string[] }[];
  };
  const wanted = typeof request.inbox === "string" ? request.inbox.toLowerCase() : undefined;
  const inbox = status.inboxes?.find((item) => !wanted || item.address === wanted);
  if (!inbox?.allows.includes("send")) return ask({ inbox: request });
  const answer = await confirm({ ...sendConfirmation(request), ...(target ? { target } : {}) });
  if (answer !== "done")
    throw new Error("HANDOFF_CANCELLED: the user did not approve sending this email");
  return ask({ inbox: { ...request, confirmed: true } });
}
