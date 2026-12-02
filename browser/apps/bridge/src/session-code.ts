// The cells a named session runs to stay on one tab and to close everything it opened.

/** The cell that opens a named session's tab (quiet background) or its own window, and keeps it. */
export function sessionOpenCode(url: string, mode: "tab" | "window"): string {
  const options = mode === "window" ? "{window:{width:1440,height:900}}" : "{quiet:true}";
  return `(async () => {
  const tab = await browser.openTab(${JSON.stringify(url)}, ${options});
  return { tabId: tab.tabId ?? tab.id, url: tab.url, title: tab.title, target: tab.target };
})()`;
}

/** The cell that closes every tab a session opened. */
export function sessionCloseCode(): string {
  return `(async () => {
  const tabs = await browser.tabs();
  let closed = 0;
  for (const tab of tabs) {
    try { await browser.closeTab(tab.tabId); closed += 1; } catch {}
  }
  return { closed };
})()`;
}
