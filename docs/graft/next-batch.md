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
