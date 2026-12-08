// The interactive React component picker: the user hovers a page, sees the React component under
// the cursor (its name, source file and line when the build keeps them), and clicks to hand that
// component's context to Graft. Read-only, like page.state.fiber(): it only reads fiber fields.
//
// reactPickMain is one self-contained function because chrome.scripting.executeScript sends it
// by source into the page's own world (where React's expando keys on DOM nodes are visible): it
// may not use anything outside its own body.

export interface ReactPickComponent {
  name: string;
  file?: string;
  line?: number;
  props: Record<string, unknown>;
}

export interface ReactPick {
  url: string;
  title: string;
  selector: string;
  tag: string;
  text: string;
  react: boolean;
  components: ReactPickComponent[];
}

export function reactPickMain(timeoutMs = 60_000): Promise<ReactPick | null> {
  const get = (value: any, key: string): any => {
    try {
      return value == null ? undefined : value[key];
    } catch {
      return undefined;
    }
  };
  const keysOf = (value: any): string[] => {
    try {
      return value && typeof value === "object" ? Object.keys(value).slice(0, 60) : [];
    } catch {
      return [];
    }
  };
  const fiberOf = (element: Element): any => {
    const key = keysOf(element).find(
      (name) => name.startsWith("__reactFiber$") || name.startsWith("__reactInternalInstance$"),
    );
    return key ? get(element, key) : undefined;
  };
  const nameOf = (fiber: any): string => {
    const type = get(fiber, "type");
    if (!type || typeof type === "string") return "";
    const inner = get(type, "render") || get(type, "type") || type;
    return String(
      get(type, "displayName") ||
        get(type, "name") ||
        get(inner, "displayName") ||
        get(inner, "name") ||
        "",
    );
  };
  const copy = (value: any, depth: number): any => {
    if (value == null || typeof value === "boolean" || typeof value === "number") return value;
    if (typeof value === "string") return value.length > 120 ? value.slice(0, 120) + "…" : value;
    if (typeof value === "function") return "[fn]";
    if (typeof value !== "object") return String(value);
    if (typeof Node !== "undefined" && value instanceof Node) return "[node]";
    if (get(value, "$$typeof")) return "[element]";
    if (depth >= 2) return Array.isArray(value) ? `[array ${value.length}]` : "[object]";
    if (Array.isArray(value)) return value.slice(0, 5).map((item) => copy(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const key of keysOf(value).slice(0, 15))
      if (!key.startsWith("_") && key !== "children") out[key] = copy(get(value, key), depth + 1);
    return out;
  };
  const selectorOf = (element: Element): string => {
    const parts: string[] = [];
    let node: Element | null = element;
    for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
      if (node.id) {
        parts.unshift(`#${node.id}`);
        break;
      }
      const tag = node.tagName.toLowerCase();
      const parent: Element | null = node.parentElement;
      const same = parent
        ? Array.from(parent.children).filter((child) => child.tagName === node!.tagName)
        : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
    }
    return parts.join(" > ");
  };
  const componentsOf = (element: Element): ReactPickComponent[] => {
    const found: ReactPickComponent[] = [];
    let fiber = fiberOf(element);
    for (let up = 0; fiber && up < 400 && found.length < 6; up++, fiber = get(fiber, "return")) {
      const name = nameOf(fiber);
      if (!name) continue;
      const source = get(fiber, "_debugSource");
      const props = copy(get(fiber, "memoizedProps"), 0);
      found.push({
        name,
        ...(typeof get(source, "fileName") === "string" ? { file: get(source, "fileName") } : {}),
        ...(typeof get(source, "lineNumber") === "number"
          ? { line: get(source, "lineNumber") }
          : {}),
        props: props && typeof props === "object" && !Array.isArray(props) ? props : {},
      });
    }
    return found;
  };
  const describe = (element: Element): ReactPick => {
    const components = componentsOf(element);
    return {
      url: location.href,
      title: document.title,
      selector: selectorOf(element),
      tag: element.tagName.toLowerCase(),
      text: (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
      react: components.length > 0,
      components,
    };
  };

  return new Promise((resolve) => {
    const box = document.createElement("div");
    const label = document.createElement("div");
    box.style.cssText =
      "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #7c5cff;background:rgba(124,92,255,.12);border-radius:4px;transition:all 60ms ease-out;display:none";
    label.style.cssText =
      "position:fixed;z-index:2147483647;pointer-events:none;font:12px/1.4 system-ui,sans-serif;color:#fff;background:#2b2140;padding:3px 7px;border-radius:4px;max-width:420px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none";
    document.documentElement.append(box, label);
    let current: Element | null = null;
    const finish = (value: ReactPick | null): void => {
      clearTimeout(timer);
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", key, true);
      box.remove();
      label.remove();
      resolve(value);
    };
    const move = (event: MouseEvent): void => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (!target || target === current) return;
      current = target;
      const rect = target.getBoundingClientRect();
      Object.assign(box.style, {
        display: "block",
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      const first = componentsOf(target)[0];
      label.textContent = first
        ? `<${first.name}>${first.file ? ` · ${first.file.split("/").slice(-2).join("/")}${first.line ? `:${first.line}` : ""}` : ""}`
        : `${target.tagName.toLowerCase()} · no React component`;
      Object.assign(label.style, {
        display: "block",
        left: `${Math.max(4, rect.left)}px`,
        top: `${rect.top > 26 ? rect.top - 24 : rect.bottom + 4}px`,
      });
    };
    const click = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      const target = document.elementFromPoint(event.clientX, event.clientY) ?? current;
      finish(target ? describe(target) : null);
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      finish(null);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    window.addEventListener("mousemove", move, true);
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", key, true);
  });
}

/** The pick as the text Graft's composer carries: component chain, source and props. */
export function reactPickText(pick: ReactPick): string {
  const lines = [`Picked on ${pick.title || pick.url} (${pick.url})`];
  if (!pick.react) lines.push("No React component found here; the element itself:");
  pick.components.forEach((component, index) => {
    const where = component.file
      ? ` (${component.file}${component.line ? `:${component.line}` : ""})`
      : "";
    lines.push(`${index === 0 ? "Component" : "inside"} <${component.name}>${where}`);
    const props = JSON.stringify(component.props);
    if (index < 2 && props !== "{}") lines.push(`  props: ${props.slice(0, 1500)}`);
  });
  lines.push(`Element: ${pick.selector}${pick.text ? ` "${pick.text}"` : ""}`);
  return lines.join("\n").slice(0, 8000);
}
