import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// Playwright's pinned revision is often not downloaded; any cached Chromium renders the same CSS.
// Graft's browser tests already keep a Chrome for Testing at the path in browser/test/helpers, so
// look there too before giving up.
export const findChrome = (chromium) => {
  if (process.env.CHROME) return process.env.CHROME;
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const pinned = chromium.executablePath();
  if (NodeFS.existsSync(pinned)) return pinned;
  const caches = [
    NodePath.join(NodeOS.homedir(), ".cache/ms-playwright"),
    NodePath.join(NodeOS.homedir(), "Library/Caches/ms-playwright"),
  ].filter(NodeFS.existsSync);
  const builds = caches
    .flatMap((cache) =>
      NodeFS.readdirSync(cache)
        .filter((d) => /^chromium-\d+$/.test(d))
        .map((d) => ({ cache, d, rev: Number(d.split("-")[1]) })),
    )
    .sort((a, b) => b.rev - a.rev);
  const candidates = [
    ...builds.flatMap(({ cache, d }) => [
      NodePath.join(cache, d, "chrome-linux64/chrome"),
      NodePath.join(cache, d, "chrome-linux/chrome"),
      NodePath.join(
        cache,
        d,
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      ),
      NodePath.join(cache, d, "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium"),
      NodePath.join(cache, d, "chrome-mac/Chromium.app/Contents/MacOS/Chromium"),
    ]),
    // The checkout's own Chrome for Testing cache (browser/test/helpers/product-launch.mjs).
    ...(NodeFS.existsSync(NodePath.join(NodeOS.homedir(), ".cache/chrome-for-testing"))
      ? NodeFS.readdirSync(NodePath.join(NodeOS.homedir(), ".cache/chrome-for-testing"))
          .sort()
          .reverse()
          .map((d) =>
            NodePath.join(
              NodeOS.homedir(),
              ".cache/chrome-for-testing",
              d,
              "chrome-linux64/chrome",
            ),
          )
      : []),
  ];
  const found = candidates.find(NodeFS.existsSync);
  if (!found) {
    console.error(
      "No Chromium found. Set CHROME=/path/to/chrome or run `pnpm exec playwright install chromium` in browser/.",
    );
    process.exit(1);
  }
  return found;
};
