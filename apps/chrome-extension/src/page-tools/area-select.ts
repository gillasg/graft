// Area capture, page side: a full-page layer where the user drags a rectangle. Sent by source
// with chrome.scripting.executeScript into Graft's isolated world, so it uses nothing outside its
// own body. Resolves the rectangle in CSS pixels plus the device pixel ratio, or null on Escape.

export interface AreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
  ratio: number;
}

// Resolves two frames after the layer is removed, so it is gone from the worker's screenshot.
export function areaSelectMain(timeoutMs = 60_000): Promise<AreaRect | null> {
  return new Promise((resolve) => {
    const [layer, frame, hint] = ["div", "div", "div"].map((tag) =>
      document.createElement(tag),
    ) as [HTMLDivElement, HTMLDivElement, HTMLDivElement];
    layer.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(15,12,30,.28)";
    frame.style.cssText =
      "position:fixed;display:none;border:2px solid #7c5cff;background:rgba(255,255,255,.08);box-shadow:0 0 0 9999px rgba(15,12,30,.28);pointer-events:none";
    hint.style.cssText =
      "position:fixed;left:50%;top:16px;transform:translateX(-50%);font:13px/1.4 system-ui,sans-serif;color:#fff;background:#2b2140;padding:6px 12px;border-radius:6px;pointer-events:none";
    hint.textContent = "Drag to capture an area for Graft · Esc cancels";
    document.documentElement.append(layer);
    layer.append(frame, hint);
    let start: { x: number; y: number } | null = null;
    const rectFrom = (event: MouseEvent) => {
      const origin = start ?? { x: event.clientX, y: event.clientY };
      return {
        x: Math.min(origin.x, event.clientX),
        y: Math.min(origin.y, event.clientY),
        width: Math.abs(event.clientX - origin.x),
        height: Math.abs(event.clientY - origin.y),
      };
    };
    const finish = (value: AreaRect | null): void => {
      clearTimeout(timer);
      window.removeEventListener("keydown", key, true);
      layer.remove();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(value)));
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") finish(null);
    };
    layer.addEventListener("mousedown", (event) => {
      event.preventDefault();
      [start, hint.style.display] = [{ x: event.clientX, y: event.clientY }, "none"];
    });
    layer.addEventListener("mousemove", (event) => {
      if (!start) return;
      const rect = rectFrom(event);
      Object.assign(frame.style, {
        display: "block",
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
    });
    layer.addEventListener("mouseup", (event) => {
      if (!start) return;
      const rect = rectFrom(event);
      finish(
        rect.width < 4 || rect.height < 4 ? null : { ...rect, ratio: window.devicePixelRatio || 1 },
      );
    });
    const timer = setTimeout(() => finish(null), timeoutMs);
    window.addEventListener("keydown", key, true);
  });
}

/** The crop in device pixels, clamped to the captured image. */
export function cropBox(
  rect: AreaRect,
  image: { width: number; height: number },
): { sx: number; sy: number; sw: number; sh: number } {
  const sx = Math.max(0, Math.round(rect.x * rect.ratio));
  const sy = Math.max(0, Math.round(rect.y * rect.ratio));
  return {
    sx,
    sy,
    sw: Math.max(1, Math.min(image.width - sx, Math.round(rect.width * rect.ratio))),
    sh: Math.max(1, Math.min(image.height - sy, Math.round(rect.height * rect.ratio))),
  };
}
