// Hosts as sign-in sees them. The host always comes from the tab's real address, never from the
// agent, so a look-alike page can never be handed another site's password.

export function hostOf(value: string): string | undefined {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : "https://" + value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.hostname.toLowerCase().replace(/^www\./, "") || undefined;
  } catch {
    return undefined;
  }
}

/** A saved login for example.com matches example.com and accounts.example.com, nothing else. */
export function sameSite(savedHost: string, pageHost: string): boolean {
  return pageHost === savedHost || pageHost.endsWith("." + savedHost);
}
