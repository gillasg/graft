// Area capture, page side of the hand-over: the worker stores the cropped image under this
// window's key; the chat page in that window (side panel or tab) takes it into its composer once.

const PREFIX = "graft-area-capture:";

interface StoredCapture {
  dataUrl?: unknown;
  name?: unknown;
}

export function captureFile(value: StoredCapture | undefined): File | undefined {
  if (typeof value?.dataUrl !== "string") return undefined;
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(value.dataUrl);
  const [, type, base64] = match ?? [];
  if (!type || !base64) return undefined;
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const name = typeof value.name === "string" && value.name ? value.name : "area.png";
  return new File([bytes], name, { type });
}

export function receiveAreaCaptures(attach: (files: File[]) => Promise<void>): void {
  void chrome.windows.getCurrent().then((window) => {
    const key = `${PREFIX}${window.id}`;
    const take = async (value: StoredCapture | undefined): Promise<void> => {
      const file = captureFile(value);
      // A hidden chat tab leaves it to the panel or tab the user is looking at.
      if (!file || document.visibilityState !== "visible") return;
      await chrome.storage.session.remove(key);
      await attach([file]);
    };
    void chrome.storage.session.get(key).then((stored) => take(stored[key] as StoredCapture));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "session" && changes[key]?.newValue)
        void take(changes[key].newValue as StoredCapture);
    });
  });
}
