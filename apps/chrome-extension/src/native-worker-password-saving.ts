// The daemon says, when this profile connects, whether Chrome's own "Save password?" offer should
// be off for it (managed) or follow the user's own setting. Agent Accounts keeps only
// the agent's logins, so on connect the user's setting comes back; the engine turns the offer off
// just before submitting a password the agent made, so it never pops up over a sign-up.

export function handlePasswordSavingMessage(candidate: unknown): boolean {
  const message = candidate as { kind?: unknown; managed?: unknown } | null;
  if (message?.kind !== "native.password-saving" || typeof message.managed !== "boolean")
    return false;
  void applyPasswordSaving(message.managed);
  return true;
}

async function applyPasswordSaving(managed: boolean): Promise<void> {
  const setting = chrome.privacy?.services?.passwordSavingEnabled;
  if (!setting) return;
  if (managed) await setting.set({ value: false }).catch(() => undefined);
  else await setting.clear({}).catch(() => undefined);
}
