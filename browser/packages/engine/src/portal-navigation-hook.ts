// Registers the opt-in before-navigate observer. It lives beside the install list, not in the
// navigation module, so observation costs one listener registration and no logic in the hot path.
import { portalHooks } from "./portal-hooks.js";

/** Adds the hook listener; called once when the engine installs its own listeners. */
export function installPortalNavigationHook(): void {
  chrome.webNavigation?.onBeforeNavigate?.addListener((event) => {
    if (!portalHooks.listenerCount("onBeforeNavigate")) return;
    portalHooks.emitBeforeNavigate({
      tabId: event.tabId,
      url: event.url,
      frameId: event.frameId,
      timeStamp: event.timeStamp,
    });
  });
}
