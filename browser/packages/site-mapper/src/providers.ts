// In-page helpers for the two built-ins that type into a site the user is signed in to: Gemini
// (make or edit an image, ask about a YouTube video) and Grok (X research). They open the site in
// a tab, type the prompt and read the answer element, exactly as a person would. Nothing here
// reads, copies or sends a cookie.

import { randomUUID } from "node:crypto";

export type ProviderId = "gemini" | "grok";

export interface ProviderSelectors {
  composer: string[];
  send: string[];
  answer: string[];
  /** Present once the page is ready for a prompt. */
  ready?: string[];
  /** The provider's stop button while an answer streams. */
  stop?: string[];
}

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  host: string;
  chatUrl: string;
  ui: ProviderSelectors;
}

export const PROVIDERS: Record<ProviderId, ProviderDefinition> = {
  gemini: {
    id: "gemini",
    name: "Gemini",
    host: "gemini.google.com",
    chatUrl: "https://gemini.google.com/app",
    ui: {
      composer: [".ql-editor[contenteditable='true']", "rich-textarea div[contenteditable='true']"],
      send: ["button[aria-label*='Send']", "button.send-button"],
      answer: ["model-response message-content", ".model-response-text", "message-content"],
      stop: ["button[aria-label*='Stop']"],
    },
  },
  grok: {
    id: "grok",
    name: "Grok",
    host: "grok.com",
    chatUrl: "https://grok.com/",
    ui: {
      composer: [".ProseMirror[contenteditable='true']", "div[contenteditable='true']", "textarea"],
      send: ["button[type='submit']", "button[aria-label*='Submit']"],
      answer: [".message-bubble", "[data-testid='assistant-message']"],
      stop: ["button[aria-label*='Stop']"],
    },
  },
};

const COMPOSER_MARK = `data-k${randomUUID().slice(0, 8)}`;
const OLD_IMAGE_MARK = `data-k${randomUUID().slice(0, 8)}`;

function sendPromptCode(definition: ProviderDefinition, prompt: string): string {
  return `const prompt = ${JSON.stringify(prompt)};
  const composers = ${JSON.stringify([...definition.ui.composer, "[role='textbox']", "textarea", "[contenteditable='true']"])};
  let marked = false;
  for (let i = 0; i < 30 && !marked; i++) {
    marked = await page.evaluate((list) => {
      // A real message box is at least a line tall; hidden mirror textareas are not.
      const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 40 && r.height >= 20; };
      for (const selector of list) {
        let found;
        try { found = [...document.querySelectorAll(selector)].find(shown); } catch { continue; }
        if (found) { document.querySelectorAll("[${COMPOSER_MARK}]").forEach((el) => el.removeAttribute("${COMPOSER_MARK}")); found.setAttribute("${COMPOSER_MARK}", ""); return true; }
      }
      return false;
    }, composers);
    if (!marked) await page.waitForTimeout(500);
  }
  if (!marked) throw new Error("PROVIDER_UI: no message box on the page; the user may be signed out, or the page changed");
  try {
    const box = page.locator("[${COMPOSER_MARK}]").first();
    await box.click();
    // Some sites keep an unsent draft in the box: clear it so only this prompt is sent.
    await page.keyboard("Control+a");
    await page.keyboard("Backspace");
    await page.cdp("Input.insertText", { text: prompt });
    await page.waitForTimeout(400);
    await box.press("Enter");
    await page.waitForTimeout(1500);
    const left = () => page.evaluate(() => { const el = document.querySelector("[${COMPOSER_MARK}]"); return el ? String(el.innerText || el.value || "").trim().length : 0; });
    if (await left()) {
      for (const selector of ${JSON.stringify(definition.ui.send)}) {
        const send = page.locator(selector).first();
        if (await send.count().catch(() => 0)) { await send.click().catch(() => {}); break; }
      }
      await page.waitForTimeout(1500);
      if (await left()) throw new Error("PROVIDER_NOT_SENT: the prompt stayed in ${definition.name}'s message box; the user is probably signed out there (sign in to ${definition.host} in Chrome), or the page changed");
    }
  } finally {
    // Any throw after the marker is set (a re-render, a navigation, a refused key) must not leave
    // the marker on the page for the rest of the tab's life.
    await page.evaluate(() => document.querySelectorAll("[${COMPOSER_MARK}]").forEach((el) => el.removeAttribute("${COMPOSER_MARK}"))).catch(() => {});
  }
`;
}

/** The page fallback: open the provider, type the prompt, read the newest answer. */
export function uiScript(
  provider: ProviderId,
  prompt: string,
  options: { timeoutMs?: number; pollMs?: number } = {},
): string {
  const definition = PROVIDERS[provider];
  const timeout = Math.min(options.timeoutMs ?? 120000, 300000);
  const poll = Math.min(Math.max(options.pollMs ?? 700, 100), 5000);
  return `(async () => {
  const deadline = Date.now() + ${timeout};
  const answers = ${JSON.stringify(definition.ui.answer.join(", "))};
  const stops = ${JSON.stringify((definition.ui.stop ?? []).join(", "))};
  const before = await page.evaluate((sel) => { try { return document.querySelectorAll(sel).length; } catch { return 0; } }, answers);
  ${sendPromptCode(definition, prompt)}
  // The newest answer element, else the page text after the prompt; never the prompt itself.
  const read = () => page.evaluate(({ sel, stop, before, prompt, label }) => {
    let items = [];
    try { items = [...document.querySelectorAll(sel)]; } catch {}
    // New answer elements, minus the user's own bubble (some sites style both alike).
    // The bubble is the prompt with at most a button label after it; an answer that repeats the
    // question still has its own text.
    const own = (el) => { const t = el.innerText.trim(); return t.startsWith(prompt) && t.length - prompt.length < 40; };
    const fresh = items.slice(before).filter((el) => !own(el));
    let text = fresh.length ? fresh[fresh.length - 1].innerText : "";
    // No answer selector matches on this page at all: fall back to the text after the prompt.
    if (!text && !items.length) { const body = document.body.innerText; const at = body.lastIndexOf(prompt); text = at >= 0 ? body.slice(at + prompt.length) : ""; }
    text = text.trim();
    if (text.startsWith(prompt)) text = text.slice(prompt.length).trim();
    // Some sites head the answer with their own name ("Grok").
    const head = text.split("\\n")[0].trim();
    if (head.toLowerCase() === label.toLowerCase()) text = text.slice(text.indexOf(head) + head.length).trim();
    // A copy for screen readers can repeat the whole answer.
    const half = (text.length - 1) / 2;
    if (Number.isInteger(half) && text.slice(0, half) === text.slice(half + 1)) text = text.slice(0, half);
    let busy = false;
    try { busy = Boolean(stop && document.querySelector(stop)); } catch {}
    return { text, busy };
  }, { sel: answers, stop: stops, before, prompt, label: ${JSON.stringify(definition.name)} });
  let last = "", stable = 0;
  while (Date.now() < deadline) {
    await page.waitForTimeout(${poll});
    const now = await read();
    if (now.text && now.text === last && !now.busy) { if (++stable >= 3) return now.text; }
    else { last = now.text; stable = 0; }
  }
  if (last) return last;
  throw new Error("PROVIDER_TIMEOUT: no answer appeared; the provider's page may have changed");
})()`;
}

/** YouTube analysis prompt and link checks, shared by the media tools. */
export function youtubeVideoId(url: string): string | undefined {
  const match =
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(
      url,
    );
  return match?.[1];
}

export function youtubePrompt(url: string, question: string): string {
  const id = youtubeVideoId(url);
  if (!id) throw new Error("YOUTUBE_URL: give a youtube.com/watch, youtu.be, shorts or live link");
  const asked = question.trim() || "Summarise the video with timestamps for the key points.";
  return `Watch this video and answer from its content: ${asked}\n\nhttps://www.youtube.com/watch?v=${id}`;
}

/** Gemini image generation and editing: the prompt, plus the script that saves the result. */
export function imagePrompt(
  prompt: string,
  options: { edit?: boolean; images?: string[] } = {},
): string {
  const verb = options.edit ? "Edit the attached image" : "Generate an image";
  const extra = options.images?.length
    ? `\nKeep the composition and identity from the attached image${options.images.length > 1 ? "s" : ""}.`
    : "";
  return `${verb}: ${prompt.trim()}. Return the image itself, with no commentary.${extra}`;
}

export function imageScript(
  prompt: string,
  options: { out?: string; images?: string[]; timeoutMs?: number } = {},
): string {
  const out = (options.out ?? "gemini-image.png").replace(/[^A-Za-z0-9._/-]+/g, "-");
  const files = options.images?.length ? JSON.stringify(options.images) : undefined;
  return `(async () => {
  const deadline = Date.now() + ${Math.min(options.timeoutMs ?? 180000, 300000)};
  ${files ? `await page.upload("input[type=file]", ${files});` : ""}
  // Images already on the page (avatar, uploads, older answers) are never the answer.
  await page.evaluate(() => document.querySelectorAll("img").forEach((img) => img.setAttribute("${OLD_IMAGE_MARK}", "")));
  try {
    ${sendPromptCode(PROVIDERS.gemini, prompt)}
    while (Date.now() < deadline) {
      await page.waitForTimeout(1000);
      const found = await page.evaluate(() => {
        const fresh = [...document.querySelectorAll("img:not([${OLD_IMAGE_MARK}])")].filter((img) => {
          const box = img.getBoundingClientRect();
          return img.complete && img.naturalWidth >= 256 && box.width >= 150 && box.height >= 150;
        });
        const image = fresh[fresh.length - 1];
        if (!image) return "";
        // Gemini shows a blob it may already have revoked: read the pixels on screen.
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        try { canvas.getContext("2d").drawImage(image, 0, 0); return canvas.toDataURL("image/jpeg", 0.92); } catch { return image.currentSrc || image.src; }
      });
      if (found) {
        const saved = await page.saveMedia(found, { name: ${JSON.stringify(out)} });
        return { saved };
      }
    }
    throw new Error("PROVIDER_TIMEOUT: Gemini returned no image; the page may have changed");
  } finally {
    await page.evaluate(() => document.querySelectorAll("img[${OLD_IMAGE_MARK}]").forEach((img) => img.removeAttribute("${OLD_IMAGE_MARK}"))).catch(() => {});
  }
})()`;
}
