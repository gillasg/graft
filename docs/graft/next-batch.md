# Next batch — Category 1: orb, overlay and side-panel UX

Audit against `main` at `645e081d` (#143). Status per item, with one line of proof each.

- [x] **Leftover synthetic cursor and working pill** — fixed by this PR.
  Cell completion now removes the agent cursor from the cell's tabs in `finalize()`
  (`browser/packages/engine/src/code-runtime-host.ts`, guarded so a tab another running cell
  still drives keeps its own); tab detach removes it on the debugger-detach listener and on
  the failed-attach path (`native-browser-session.ts`); `page.keep()` removes it for every
  kept tab (`native-browser-library.ts` `keepTabs`). Covered by
  `browser/packages/engine/test/cell-tabs.test.mjs`.
- [x] **Overlay Stop aborts the run** — fixed by this PR.
  The pill's ■ sent the transcript message whenever no orb box was mounted in the tab
  (`cursor-controls.ts` `controlKind`); it now always sends Stop, and the worker aborts the
  running cell on that tab (`orb-worker.ts`, `cancelCellForTab` in `code-runtime-host.ts`).
  `cursor-controls.test.mjs` asserts Stop in both summoned states.
- [x] **Side-panel continuity, per-tab summing** — continuity already on main, cross-tab pull fixed.
  ↗/⌘↵ already open the side panel on the orb's own chat (`orb-page.ts` `toSidePanel`/
  `promote`, `orb-worker.ts` `toPanel`). A tab that never had a chat borrowed the last
  same-site chat from another tab on first summon (`orb-box-rules.ts` `chatOnOpen`); that
  branch is gone, so Tab B starts fresh and scoped to Tab B. `cursor-box-soak.test.mjs` updated.
- [x] **Working-pill design language unified with the summon box** — fixed by this PR.
  The engine pill drew a ☰ expand glyph and a ■ text glyph; it now draws the summon bar's own
  ↗ and stop-square SVG paths (`cursor-page.ts`), on the shared island tokens. No hamburger
  anywhere. `cursor-pill-unified.test.mjs` asserts the glyphs and the absence of ☰.
- [x] **Model badge/selector in the orb box, restored from history** — restored by this PR.
  The orb used to show the framed chat, whose composer carried `PiModelPicker` +
  `PiThinkingPicker` as one small line under the composer (commit `cb93d3ee`); commit
  `2298ab9e` replaced the framed chat with the cursor box and the row went with it. The exact
  components (still live in `packages/ui/src/pi-model-picker.tsx`, used by the side-panel
  composer) are back under the orb field (`orb-view.tsx` `ModelMeta`), wired through
  `OrbSession.catalogChoice`/`selectModel`, styled as the historical
  `.composer-meta` line in `orb.css`. No new badge was designed.
- [x] **Subtle purple page accent; first-time setup and Chrome readiness** — already on main,
  launch helper added by this PR.
  The page glow is the purple island token set (`packages/ui/src/tokens.css`
  `--graft-island-glow*`, mirrored in `cursor-mark.ts`, painted by `cursor-page.ts`), and
  Settings carries Setup & Chrome Readiness with live status cards
  (`packages/ui/src/setup-readiness.tsx`), with first-run setup checks beside it
  (`first-run-setup.tsx`). The missing piece was a launchable helper: `chromeLaunchArgv`
  (`packages/protocol/src/chrome-launch-flags.ts`) now returns the spawn argv per OS — silent
  debugger flag included, merged without duplicates — and the copyable relaunch command is
  built from it. Argv logic tested in `chrome-launch-flags.test.mjs`.
- [x] **Orb dark-mode transparency (`light dark`) from #143 survives** — already on main, untouched.
  `orb.css` root rule, `orb.html` meta, the iframe style and the reveal sync all declare both
  schemes; `apps/chrome-extension/test/orb-color-scheme.test.mjs` (from #143) still passes
  unchanged and nothing here touches those files' scheme rules.

# Next batch — Category 2: core browser and reliability bugs

Audit against `main` at `645e081d` (#143) for the Category 2 items; Category 1 above
landed with PR #144. Status per item, with one line of proof each.

- [x] **1. `openTab(..., {newTab: true})` spawning a new Chrome window** — fixed by this PR.
  The normal engine path already opens in the user's window by default
  (`native-browser-open-tab.ts` `createTab`, `space: "tabs"` default in `engine-config.ts`),
  but the CDP endpoint's `newTab` called `spaceWindow(chatId)` unconditionally, which creates
  a window when the chat has none. It now names an existing window
  (`existingUserWindowId`/`pickExistingWindowId` in `native-browser-spaces.ts`, used by
  `native-browser-cdp.ts` `newTab`; no window is created, and the tab is recorded as `tabs`,
  not `window`, so idle cleanup cannot close the user's window). The isolated-browser-context
  path is unchanged: naming a `browserContextId` is the caller asking for that context's tab.
  Covered by `cdp-existing-window.test.mjs`.

- [x] **2. `page.goto()` hanging on SPA OAuth routes** — fixed by this PR (local fixture; the
  live my.contabo.com route was not reproduced). `navigateReady` finished on the first
  DOMContentLoaded and removed its listeners, so a shell→IdP→callback redirect chain raced
  the settle: the next `evaluate()` landed on a dying context and timed out (10–35 s) with an
  empty tree. Listeners now stay up through the settle and a commit during it restarts the
  settle on the final document, bounded by the caller's deadline and 10 redirects
  (`native-browser-navigation.ts` `navigateReady`). Covered by `navigate-redirect.test.mjs`
  (mocked webNavigation + settle probe, shell doc `loading` then an IdP commit mid-settle).

- [x] **3a. `browser.read()` crash on a challenge wall** — fixed by this PR.
  `__readUrl` did `page.url().catch(...)`, but `page.url()` is a synchronous callable string
  (a value or `undefined`), never a promise, so the read died with
  "page.url(...).catch is not a function" exactly on walls. It now reads the value with the
  requested URL as fallback (`code-api-context.ts` `__readUrl`). Covered by
  `read-wall-links.test.mjs`.

- [x] **3b. `page.read()` auto-scroll on a CAPTCHA/wall** — fixed by this PR (heuristic).
  `__pageRead` now asks the existing page-side challenge detector before any scrolling and
  skips the list collector, window feed and panel scrollers when a bot-check/captcha/block/
  rate-limit/login wall is present, saying so in `notes` (`code-api-read.ts`). Heuristic:
  any challenge the detector names counts, login included. Covered by
  `read-wall-links.test.mjs`.

- [x] **3c. `page.links(css)` returning non-matching anchors** — fixed by this PR.
  `__readLinks` took the first element matching the selector as a root and fell back to
  `<body>` when nothing matched, so a missing selector returned every anchor on the page (and
  an anchor selector returned the first anchor's descendants). It now keeps only anchors that
  match the selector or sit inside an element that does, and returns `[]` on no match
  (`code-api-playwright.ts` `__readLinks`). Covered by `read-wall-links.test.mjs`.

- [x] **4a. `page.press("Enter")` doing nothing** — fixed by this PR.
  `page.press(element, key)` parsed a lone `"Enter"` as a CSS selector. A one-argument
  `page.press` now aliases known key names (Enter, Escape/Esc, Tab, arrows, Home/End,
  PageUp/PageDown, Space, single characters) to the keyboard step, and anything else fails
  with an `INVALID_INPUT` hint naming `page.keyboard.press` (`code-api.ts` `press`).
  `locator.press(key)` and `page.keyboard.press(key)` already worked. Covered by
  `press-list.test.mjs`.

- [x] **4b. `page.list()` returning 0 on x.com/search** — fixed by this PR (heuristic; live
  x.com was not reproduced). The row guess required ≥3 rows with client rects, and row text
  came only from `innerText`; with `<main>` inert/hidden behind a dialog the rows are
  rectless and `innerText`-empty, so the guess missed or every row collapsed to one empty
  key. `__listStep` now falls back to present (DOM) rows when no guess has 3 visible ones,
  and to `textContent` when `innerText` is empty (`code-api-list.ts`). Covered by
  `press-list.test.mjs` against a stand-in DOM.

- [x] **5. `graft read --static` with no daemon running** — fixed by this PR.
  `runRead` always sent a browser cell, so `--static` failed when no daemon was up. It now
  falls back, only for `--static` and only on a daemon-unavailable failure
  (`Graft is not running` / connection refusal, `DAEMON_UNAVAILABLE` in `read-cmd.ts`), to a
  standalone HTTP fetch → Markdown (`read-static.ts`, browser-crawl's static `scrape`, lazily
  imported; no tab, no JavaScript, no Chrome cookies — said in `notes`). Covered by
  `read-cmd.test.mjs` (stubbed fallback, no-fallback cases, and a real local-HTTP read).

- [x] **6a. Password-manager `chrome-extension://` frame detach vs “another debugger”** —
  fixed by this PR. Attach blocks are now classified (`attachBlockKind` in
  `native-browser-attach-block.ts`): a `chrome-extension://` frame block names the manager
  menu and the fix (close it, or `graft settings set passwordManagerAutofill=true`), a
  debugger block names DevTools. The inner attach retry in `native-browser-session.ts` no
  longer relabels a frame cause as “Another debugger is already attached”. Covered by
  `debugger-renew.test.mjs`.

- [x] **6b. `passwordManagerAutofill` in `graft settings set`** — already shipped on main,
  untouched. `apps/cli/src/settings.ts:11` lists it among the settable settings (help at
  `apps/cli/src/commands.ts:601`), with tests in `apps/cli/test/settings-human.test.mjs:18`.

- [x] **6c. Chrome-native autofill suppression, zero OS HID** — already shipped on main,
  untouched. `CHROME_AUTOFILL_SUPPRESSION_SCRIPT`
  (`browser/packages/engine/src/native-browser-autofill.ts:121`) rewrites visible login
  fields to `autocomplete="one-time-code"` before focus (original kept under
  `data-signin-autofill`, `:138`), explicitly with no OS-level keystrokes (`:114-120`); it
  runs from the sign-in paths (`native-browser-signin-page.ts:178`,
  `native-browser-autofill-runtime.ts:34`) only when the user opted in. The `new-password`
  variant is deliberately not used: the sign-in scan treats a marked field as the username
  field, never as a one-time-code field (`native-browser-autofill.ts:117-118`).

- [x] **8. Endless extension self-reload when `native-dist` and the stable folder disagree** —
  fixed by this PR. `apps/native-host/scripts/install.mjs` now copies the new build into the
  stable folder (`copyToStableFolder(nativeDist, extension)`, the same helper `scripts/setup.mjs`
  uses) and names that folder as the browser extension, instead of writing only `native-dist`.
  Defence in depth in the extension: `mayReloadForBuild` takes the daemon build it is reloading
  for and reloads at most once per mismatched build (`self-reload.ts` `RELOAD_FOR_KEY`,
  `native-worker.ts`), so a folder mismatch logs on instead of reloading every ten minutes
  forever; a later, different build may still reload. Covered by `extension-folder.test.mjs`
  and `self-reload.test.mjs`.

- [x] **9. `launchctl bootstrap` failing with a bare “5: Input/output error”** — fixed by this
  PR (logging + settle; ordering unchanged). `installLaunchAgent` still writes the plist
  before bootout/bootstrap, but now waits (bounded, 5 s) for the old job to actually unload —
  bootstrapping against a still-unloading job is what produced error 5 and the `load -w`
  fallback that restarted the supervisor twice — and logs the failure decoded
  (`describeBootstrapFailure` in `apps/native-host/scripts/launch-agent.mjs`: error 5 means
  the previous job may still be unloading or already loaded) before any fallback, which now
  only runs when the label is not loaded. Covered by `launch-agent.test.mjs`. Not exercised
  on a real Mac here (Linux container); the decode and wait are unit-tested, the launchctl
  interaction is not.

- [x] **7. Undefined `clientInstanceId` surfacing as “Invalid UUID” on a fresh install** —
  fixed by this PR (pre-existing startup race, not caused by PR A or this PR: a just-loaded
  extension can report a browser before its identity is minted). `__profiles()` now filters
  entries with no usable id (`__usableProfiles`, `code-api-profiles.ts`), so an undefined id
  can never reach `openTab`'s schema; `__pickClient` (and `__poolAcross`) settle briefly
  (~1.5 s) for the identity to arrive via `__profilesSettled`, and if none does they throw a
  clear `BROWSER_STARTING` instead of the misleading UUID message (a truly absent browser
  still says `BROWSER_OFFLINE`). Covered by `tab-factory-role-diff.test.mjs` (empty-id,
  blank-id, mixed and late-arriving-id cases).
# Next batch — Category 3: security and idle CPU

Audit against `main` at `eb0af12f` (#144). Status per item, with one line of proof each.

- [x] **Token shapes masked in glance output, even in plain fields** — already on main, extended.
  #132 shipped `maskTokenPatterns` (`browser/packages/engine/src/token-patterns.ts:7`):
  `hf_[A-Za-z0-9]{15,}`, `sk-[A-Za-z0-9_-]{15,}`, `ghp_[A-Za-z0-9]{20,}`,
  `github_pat_[A-Za-z0-9_]{20,}`, `xai-[A-Za-z0-9]{15,} → [redacted]`, applied page-side and
  realm-side in glance (`code-api-glance.ts`) and at the step/call seal
  (`native-browser-secrets.ts` `hideSecrets`, via `code-runtime-seal.ts`). This PR closes the
  one output path that bypassed it: the finished cell a REPL prints. `cellResultFields`
  (`code-runtime-cell.ts:149`, used at `code-runtime-host.ts:300`) now masks the transcript,
  the return value (deep, via `maskTokenPatternsInValue` at `token-patterns.ts:21`) and the
  error; job results and items are masked where they land
  (`code-runtime-job-control.ts:107,313`). Tests in `browser/packages/engine/test/token-masking.test.mjs`:
  every shape in free text, textarea, a plain `type=text` input and page text; precision —
  `sk-learn`, `hf_dataset`, `skidoo`, `gh-pages` pass through unmangled.
- [x] **`graft mcp --tools code` idle CPU** — fixed by this PR.
  With no daemon running the server itself made no connection attempts at idle; the burn was
  the catalog and skills watchers re-reading and re-hashing every learned site every 5 s
  (~1.9 s CPU per cycle with this machine's 140-site registry). The catalog now lives in
  `apps/cli/src/mcp-catalog.ts`: background poll 5 s → 60 s (`watchCatalog`, line 48; env
  `GRAFT_CATALOG_POLL_MS` still tunes it) and on-demand refresh when the catalog is stale
  (`refreshCatalogIfStale`, line 73) from the calls that read it; the skills poll matches at
  60 s (`apps/cli/src/mcp-resources.ts:197`). Reads were always fresh on demand, so behaviour
  with a daemon present is unchanged apart from slower unsolicited change notifications.
  Regression test `apps/cli/test/mcp-idle-cpu.test.mjs` spawns the real server over a
  60-site fake registry, settles, and asserts under 0.3 s of utime+stime over a 10 s idle
  window (measured ~1.2 s before, ~0.19 s after on this machine).
