// Graft's isolated half of notification events: takes what the page-world hook posted and hands
// it to the worker. The worker reads the page address from the sender tab, never from the page.

const PER_MINUTE = 30;
let windowStart = 0;
let sent = 0;

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window) return;
  const data = (event.data as { __nq7?: Record<string, unknown> } | null)?.__nq7;
  if (!data || typeof data !== "object") return;
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    sent = 0;
  }
  if (++sent > PER_MINUTE) return;
  void chrome.runtime
    .sendMessage({
      kind: "graft.native.web-notification",
      via: data.via === "worker" ? "worker" : "page",
      title: String(data.title ?? "").slice(0, 300),
      body: String(data.body ?? "").slice(0, 2000),
      tag: String(data.tag ?? "").slice(0, 200),
    })
    .catch(() => undefined);
});
