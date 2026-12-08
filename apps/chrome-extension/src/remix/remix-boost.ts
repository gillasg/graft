// "Handle with Graft": a small, opt-in pill on Gmail, Slack and X that starts a chat about the
// page the user is on. It lives in one closed shadow root with no markers of its own, so a page
// script scanning the DOM never finds Graft in it; switching the setting off removes it at once.

const SETTING_KEY = "graftRemixSites";
const SITES: Array<{ match: RegExp; label: string }> = [
  { match: /(^|\.)mail\.google\.com$/, label: "Handle this email with Graft" },
  { match: /(^|\.)gmail\.com$/, label: "Handle this email with Graft" },
  { match: /(^|\.)app\.slack\.com$/, label: "Handle this thread with Graft" },
  { match: /(^|\.)slack\.com$/, label: "Handle this thread with Graft" },
  { match: /(^|\.)(x|twitter)\.com$/, label: "Handle this post with Graft" },
];

let host: HTMLElement | undefined;
let enabled = false;
let watching = false;

export function installRemixBoost(): void {
  if (window.top !== window) return;
  const site = SITES.find((item) => item.match.test(location.hostname));
  if (!site) return;
  void chrome.storage.local
    .get(SETTING_KEY)
    .then((stored) => {
      enabled = (stored as Record<string, unknown>)[SETTING_KEY] === true;
      if (enabled) mount(site.label);
    })
    .catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[SETTING_KEY]) return;
    enabled = changes[SETTING_KEY].newValue === true;
    if (enabled) mount(site.label);
    else unmount();
  });
  if (!watching) {
    watching = true;
    // Single-page apps replace most of the page; the pill is outside that tree, so it only
    // needs to come back after a full teardown.
    const keep = (): void => {
      if (enabled && !host?.isConnected) mount(site.label);
    };
    new MutationObserver(() => requestAnimationFrame(keep)).observe(document.documentElement, {
      childList: true,
      subtree: false,
    });
  }
}

function mount(label: string): void {
  if (host?.isConnected) return;
  const element = document.createElement("div");
  element.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483645";
  const shadow = element.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pill";
  button.textContent = label;
  button.addEventListener("click", () => {
    void chrome.runtime
      .sendMessage({ kind: "graft.remix.open", url: location.href, label })
      .catch(() => undefined);
  });
  shadow.append(style, button);
  document.documentElement.append(element);
  host = element;
}

function unmount(): void {
  host?.remove();
  host = undefined;
}

const CSS = `
.pill {
  all: unset;
  box-sizing: border-box;
  padding: 7px 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  background: #14161a;
  color: #eceef1;
  font: 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  letter-spacing: 0.01em;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
  cursor: pointer;
  opacity: 0.9;
  transition: opacity 120ms ease, transform 120ms ease;
}
.pill:hover { opacity: 1; transform: translateY(-1px); }
.pill:focus-visible { outline: 2px solid #9fd4ff; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .pill { transition: none; } }
`;
