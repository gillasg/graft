// Category 2 item 2: goto() to a deep SPA route that bounces through an OAuth redirect (a
// full-page reload to a second document) settles on the FINAL document. The first document
// reaching DOMContentLoaded must not end the navigation: a commit during the settle restarts
// it, so the caller's next evaluate() does not land on a dying context and time out.
import assert from "node:assert/strict";
import test from "node:test";

function event() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    fire: (...args) => [...listeners].forEach((fn) => fn(...args)),
  };
}
const nav = {
  onCommitted: event(),
  onDOMContentLoaded: event(),
  onErrorOccurred: event(),
  onHistoryStateUpdated: event(),
  onReferenceFragmentUpdated: event(),
};
let doc = "shell";
globalThis.chrome = {
  debugger: {
    sendCommand: async (_debuggee, method) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f1" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate") {
        // The settle probe: the shell doc stays "loading" until the redirect lands, then the
        // final doc is complete and quiet.
        const value =
          doc === "shell"
            ? {
                ready: "loading",
                idle: 0,
                url: "https://app.test/deep",
                document: "d1",
                changes: 0,
              }
            : { ready: "complete", idle: 1000, url: doc, document: "d2", changes: 0 };
        return { result: { value } };
      }
      return {};
    },
    onEvent: event(),
    onDetach: event(),
  },
  tabs: {
    get: async () => ({ url: doc === "shell" ? "https://app.test/deep" : doc }),
    update: async () => ({}),
    onRemoved: event(),
  },
  webNavigation: nav,
  runtime: { onInstalled: event(), onStartup: event(), id: "x" },
  storage: { local: { get: async () => ({}), set: async () => {} } },
};

const { navigateReady } = await import("../dist/native-browser-navigation.js");
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a redirect commit during the settle is followed to the final document", async () => {
  const pending = navigateReady(7, "https://app.test/deep", 5000);
  await tick();
  nav.onCommitted.fire({ tabId: 7, frameId: 0, url: "https://app.test/deep" });
  nav.onDOMContentLoaded.fire({ tabId: 7, frameId: 0, url: "https://app.test/deep" });
  // The SPA shell boots, decides it needs sign-in, and reloads to the identity provider.
  await new Promise((resolve) => setTimeout(resolve, 150));
  nav.onCommitted.fire({ tabId: 7, frameId: 0, url: "https://idp.test/authorize" });
  doc = "https://idp.test/authorize";
  nav.onDOMContentLoaded.fire({ tabId: 7, frameId: 0, url: "https://idp.test/authorize" });
  const landed = await pending;
  assert.equal(landed.timedOut, false);
  assert.equal(
    landed.url,
    "https://idp.test/authorize",
    "settles on the final document, not the shell",
  );
  assert.equal(landed.idle, true);
});

test("a plain single-document navigation still settles on that document", async () => {
  doc = "https://app.test/plain";
  const pending = navigateReady(8, "https://app.test/plain", 5000);
  await tick();
  nav.onCommitted.fire({ tabId: 8, frameId: 0, url: "https://app.test/plain" });
  nav.onDOMContentLoaded.fire({ tabId: 8, frameId: 0, url: "https://app.test/plain" });
  const landed = await pending;
  assert.equal(landed.timedOut, false);
  assert.equal(landed.url, "https://app.test/plain");
});
