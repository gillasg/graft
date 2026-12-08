import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));

test("a full-page chat URL moves to the side panel; the capture page is the one exception", async () => {
  const page = await readFile(join(app, "src/chat-page.ts"), "utf8");
  assert.match(page, /pageParams\.get\("host"\) !== "panel"/);
  assert.match(page, /location\.replace\(panel\)/);
  assert.match(page, /pageParams\.get\("capture"\) !== "1"/);
});

test("a chat opens as the side panel; only --typed opens the full page to type on camera", async () => {
  const tabs = await readFile(join(app, "src/native-worker-tabs.ts"), "utf8");
  assert.match(tabs, /return `\$\{chrome\.runtime\.getURL\("sidepanel\.html"\)\}\?chatId=/);
  assert.match(tabs, /captureChatUrl/);
  assert.match(tabs, /chat\.html"\)\}\?chatId=\$\{encodeURIComponent\(chatId\)\}&capture=1/);
});

test("the side panel reads a chatId link, so a CLI run lands on that chat", async () => {
  const panel = await readFile(join(app, "src/sidepanel-page.ts"), "utf8");
  assert.match(panel, /searchParams\.get\("chatId"\)/);
  assert.match(panel, /sidepanel\.html/);
});
