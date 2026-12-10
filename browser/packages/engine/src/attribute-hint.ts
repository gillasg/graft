// A locator that misses should name the control that almost matched, by the attribute it
// actually has. The scan runs in the page; the message is built here so a test can pin it.

export interface AttributeHit {
  tag: string;
  role: string;
  placeholder: string;
  label: string;
  text: string;
}

export interface AttributeQuery {
  by: string;
  value: string;
}

/** Page function. Self-contained: Runtime.evaluate runs its source in the page. */
export function collectAttributeHits(): AttributeHit[] {
  const roots: (Document | ShadowRoot | Element)[] = [document];
  const elements: Element[] = [];
  for (let index = 0; index < roots.length; index++) {
    const root = roots[index];
    if (!root) continue;
    for (const element of root.querySelectorAll("input, textarea, select, button, a, [role]")) {
      elements.push(element);
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const hits: AttributeHit[] = [];
  for (const el of elements) {
    const control = el as HTMLInputElement;
    const ids = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
    const labelled = ids
      .map((id) =>
        el.getRootNode() instanceof Document
          ? (document.getElementById(id)?.textContent ?? "")
          : "",
      )
      .join(" ");
    const label = (
      el.getAttribute("aria-label") ||
      labelled ||
      [...(control.labels ?? [])].map((item) => item.textContent ?? "").join(" ")
    )
      .replace(/\s+/g, " ")
      .trim();
    const text = ((el as HTMLElement).innerText || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    const placeholder = (el.getAttribute("placeholder") ?? "").replace(/\s+/g, " ").trim();
    const role = (el.getAttribute("role") || el.tagName || "").toLowerCase();
    if (!label && !placeholder && !text) continue;
    hits.push({
      tag: el.tagName.toLowerCase(),
      role,
      placeholder,
      label,
      text,
    });
    if (hits.length >= 40) break;
  }
  return hits;
}

export function missMessage(query: AttributeQuery, hits: readonly AttributeHit[]): string {
  const wanted = wantedText(query);
  const sought = soughtOf(query, wanted);
  const head = `no ${sought} ${JSON.stringify(wanted)}`;
  const hit = nearest(wanted, hits);
  return hit ? `${head}; ${hit.where}: use ${hit.use}` : head;
}

/** The visible interactive controls closest to `wanted`, at most five. Page-side, self-contained. */
export function collectSimilarControls(wanted: string): { role: string; name: string }[] {
  const needle = String(wanted || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!needle) return [];
  const selector =
    "button,a[href],input,select,textarea,[role=button],[role=link],[role=textbox],[role=searchbox],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=listbox],[role=tab],[role=menuitem],[role=option],[role=slider],[role=spinbutton]";
  const nameOf = (el: Element): string =>
    (
      el.getAttribute("aria-label") ||
      (el as HTMLElement).innerText ||
      el.textContent ||
      el.getAttribute("placeholder") ||
      (el as HTMLInputElement).value ||
      el.getAttribute("alt") ||
      el.getAttribute("title") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
  const roleOf = (el: Element): string => {
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "search") return "searchbox";
      if (type === "button" || type === "submit") return "button";
      return "textbox";
    }
    if (tag === "select") return "combobox";
    return tag;
  };
  const visible = (el: Element): boolean => {
    const node = el as HTMLElement;
    const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    if (node.checkVisibility && !node.checkVisibility({ visibilityProperty: true })) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  };
  const score = (name: string): number => {
    const lower = name.toLowerCase();
    if (lower === needle) return 100;
    if (lower.includes(needle) || needle.includes(lower)) return 80;
    const words = new Set(needle.split(/\s+/).filter((word) => word.length > 1));
    let shared = 0;
    for (const word of lower.split(/\s+/)) if (words.has(word)) shared += 1;
    return shared * 20;
  };
  const roots: (Document | ShadowRoot)[] = [document];
  const elements: Element[] = [];
  for (let index = 0; index < roots.length; index++) {
    const root = roots[index];
    if (!root) continue;
    for (const el of root.querySelectorAll(selector)) {
      elements.push(el);
      const shadow = (el as HTMLElement).shadowRoot;
      if (shadow) roots.push(shadow);
      if (elements.length >= 400) break;
    }
    if (elements.length >= 400) break;
  }
  const ranked: { score: number; role: string; name: string }[] = [];
  for (const el of elements) {
    const name = nameOf(el);
    if (!name || !visible(el)) continue;
    const points = score(name);
    if (points > 0) ranked.push({ score: points, role: roleOf(el), name });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, 5).map(({ role, name }) => ({ role, name }));
}

export function wantedText(query: AttributeQuery): string {
  if (query.by !== "css") return query.value;
  const match = /\[(?:placeholder|aria-label|name)\s*=\s*['"]?([^'"\]]+)['"]?\]/i.exec(query.value);
  return (match?.[1] ?? query.value).trim();
}

function soughtOf(query: AttributeQuery, wanted: string): string {
  if (
    query.by === "placeholder" ||
    query.by === "label" ||
    query.by === "text" ||
    query.by === "role"
  )
    return query.by;
  if (query.by === "css") {
    const attr = /\[(placeholder|aria-label)\s*=/i.exec(query.value);
    if (attr?.[1]?.toLowerCase() === "placeholder") return "placeholder";
    if (attr?.[1]?.toLowerCase() === "aria-label") return "label";
  }
  return wanted === query.value ? `element matching` : "element matching";
}

function nearest(
  wanted: string,
  hits: readonly AttributeHit[],
): { where: string; use: string } | undefined {
  const needle = wanted.replace(/\s+/g, " ").trim().toLowerCase();
  if (!needle) return undefined;
  let best: { score: number; where: string; use: string } | undefined;
  for (const hit of hits) {
    const options = [
      hint(hit, "label", hit.label, needle),
      hint(hit, "placeholder", hit.placeholder, needle),
      hint(hit, "text", hit.text, needle),
    ];
    for (const option of options) {
      if (!option) continue;
      if (!best || option.score > best.score) best = option;
    }
  }
  return best ? { where: best.where, use: best.use } : undefined;
}

function hint(
  hit: AttributeHit,
  kind: "label" | "placeholder" | "text",
  value: string,
  needle: string,
): { score: number; where: string; use: string } | undefined {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const lower = text.toLowerCase();
  const score = lower === needle ? 3 : lower.includes(needle) || needle.includes(lower) ? 2 : 0;
  if (!score) return undefined;
  const noun =
    hit.tag === "input" || hit.tag === "textarea" || hit.tag === "select"
      ? "an input"
      : `a ${hit.tag || "element"}`;
  if (kind === "label") {
    return {
      score: score + 1,
      where: `${noun} has aria-label ${JSON.stringify(text)}`,
      use: `getByLabel(${JSON.stringify(text)})`,
    };
  }
  if (kind === "placeholder") {
    return {
      score,
      where: `${noun} has placeholder ${JSON.stringify(text)}`,
      use: `getByPlaceholder(${JSON.stringify(text)})`,
    };
  }
  const role =
    hit.role === "button" || hit.tag === "button"
      ? "button"
      : hit.role === "a" || hit.tag === "a"
        ? "link"
        : hit.role || noun;
  return {
    score: score - 1,
    where: `a ${role} has text ${JSON.stringify(text)}`,
    use: `getByRole(${JSON.stringify(role)}, {name: ${JSON.stringify(text)}})`,
  };
}
