// bu.inbox: the Agent Inbox from agent code. The permission tier is enforced by the machine for
// every call: OTP & verification only refuses everything but status, Read & draft refuses send,
// and Full permissions sends on its own with no per-message prompt (the user chose that when they
// turned it on in Manage → Sign-in).

type Ask = (request: unknown) => Promise<unknown>;

const ACTIONS = new Set(["status", "list", "search", "read", "watch", "draft", "send"]);

export function isInboxCall(value: unknown): boolean {
  const inner = (value as { inbox?: { action?: unknown } } | null)?.inbox;
  return Boolean(inner && typeof inner === "object" && ACTIONS.has(String(inner.action)));
}

export async function inboxCall(
  value: { inbox: Record<string, unknown> },
  ask: Ask,
): Promise<unknown> {
  const { target: _target, ...request } = value.inbox;
  void _target;
  return ask({ inbox: request });
}
