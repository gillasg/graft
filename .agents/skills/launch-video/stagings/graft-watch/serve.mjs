// One staging for the "watch" launch video: a fictional lamp shop, a separate staging Chrome with
// Graft's extension, and a stage.json the drive script reads. Keeps running. Usage: serve.mjs <out-dir>
//
// Run `pnpm build` and start Graft (`graft doctor`) first. This never touches the user's Chrome,
// the live graft-chrome service or the `recording` profile.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  fixture,
  launchChrome,
  prepareStaging,
} from "../../scripts/stage-env.mjs";

const out = NodePath.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("usage: serve.mjs <out-dir>");
NodeFS.mkdirSync(out, { recursive: true });

// The story and its runtime assets travel with the staging folder, so `sheet.sh`/`render.sh`
// work on <out> without knowing where the skill lives.
const skill = NodePath.resolve(import.meta.dirname, "../..");
const assets = {
  "story.html": NodePath.join(skill, "stagings/graft-watch/story.html"),
  "kit.js": NodePath.join(skill, "assets/kit.js"),
  "geist-latin.woff2": NodePath.join(skill, "assets/geist-latin.woff2"),
  "logo.svg": NodePath.join(skill, "assets/graft-icon.svg"),
  "logo.png": NodePath.join(skill, "assets/graft-icon-128.png"),
};
for (const [name, source] of Object.entries(assets))
  if (!NodeFS.existsSync(NodePath.join(out, name)))
    NodeFS.copyFileSync(source, NodePath.join(out, name));

const PRODUCT = "Arc floor lamp";
const PRICE = "$189";
const store = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Lamplight — ${PRODUCT}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 -apple-system, BlinkMacSystemFont, system-ui, sans-serif; color: #191817; background: #f6f3ee; }
  header { display: flex; align-items: center; justify-content: space-between; padding: 22px 64px; border-bottom: 1px solid #e2ddd4; }
  .name { font-weight: 650; letter-spacing: -.02em; }
  nav { display: flex; gap: 22px; color: #6c665d; font-size: 14px; }
  main { display: grid; grid-template-columns: 1.05fr .95fr; gap: 64px; max-width: 1180px; margin: 56px auto; padding: 0 24px; }
  .photo { border-radius: 18px; background: radial-gradient(120% 90% at 60% 20%, #fff6e2, #e9dfcd 55%, #d8ccb6); min-height: 470px; display: grid; place-items: center; }
  .photo span { width: 190px; height: 300px; border-radius: 95px 95px 14px 14px; background: linear-gradient(#f7e3b8, #e5cb94); box-shadow: 0 24px 60px rgba(90, 70, 30, .28); }
  h1 { margin: 6px 0 10px; font-size: 38px; letter-spacing: -.035em; line-height: 1.1; }
  .maker { color: #8a8175; font-size: 13px; text-transform: uppercase; letter-spacing: .12em; }
  .price { margin: 22px 0 8px; font-size: 26px; }
  .stock { display: inline-flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 999px; background: #f0e3de; color: #8a3a2c; font-size: 13px; }
  .stock i { width: 7px; height: 7px; border-radius: 50%; background: #b6503e; }
  p { color: #5f594f; max-width: 46ch; }
  button { margin-top: 26px; padding: 13px 22px; border: 0; border-radius: 10px; background: #27241f; color: #f8f5ef; font: inherit; font-weight: 600; }
</style></head>
<body>
  <header><div class="name">Lamplight</div><nav><span>Floor lamps</span><span>Table lamps</span><span>Journal</span></nav></header>
  <main>
    <div class="photo"><span></span></div>
    <section>
      <div class="maker">Lamplight Studio</div>
      <h1>${PRODUCT}</h1>
      <div class="price">${PRICE}</div>
      <div class="stock" id="stock"><i></i>Sold out — notify me</div>
      <p>A warm, dimmable arc in brushed brass. 1.7 m reach, weighted marble base, made in small batches.</p>
      <button>Notify me when it is back</button>
    </section>
  </main>
  <script>
    // The check a watcher can read: a tiny JSON endpoint the page also uses.
    async function refresh() {
      const reply = await fetch("/api/stock").then((r) => r.json()).catch(() => ({ inStock: false }));
      document.getElementById("stock").innerHTML = reply.inStock
        ? "<i style='background:#3f7d52'></i>In stock — ships in 2 days"
        : "<i></i>Sold out — notify me";
    }
    refresh();
  </script>
</body></html>`;

const site = await fixture({
  "/": { body: store },
  "/api/stock": {
    type: "application/json",
    body: JSON.stringify({ product: PRODUCT, price: PRICE, inStock: false }),
  },
});

const staging = await prepareStaging(out);
const chrome = await launchChrome({ profile: staging.profile, url: site.url });
NodeFS.writeFileSync(
  NodePath.join(out, "stage.json"),
  JSON.stringify(
    {
      fixture: { origin: site.origin, url: site.url, product: PRODUCT, price: PRICE },
      chromePort: chrome.port,
      profile: staging.profile,
      home: staging.home,
      display: chrome.env.DISPLAY ?? process.env.DISPLAY ?? null,
    },
    null,
    2,
  ),
);
console.log(`fixture ${site.url}`);
console.log(`staging Chrome on CDP ${chrome.port}`);
console.log(`ready: ${NodePath.join(out, "stage.json")}`);

const stop = async () => {
  chrome.close();
  await site.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await new Promise(() => {});
