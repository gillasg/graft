---
name: launch-video
description: Make a short launch video (1920x1080 MP4 plus an outro PNG and a raw proof clip) that demos a Graft feature from the real product, for an X/Twitter announcement, Show HN post or release thread. Use when asked for a launch video, demo video, feature teaser, announcement clip, or to add a video to a release.
---

# Launch videos

A launch video is 20–30 seconds: real Graft goes through one story in two or three beats, the
camera punches in on each, a caption names it, and an outro card closes. Frames are rendered one
by one in headless Chromium against a single `story.html`, so the result is deterministic: the
same story always renders the same video.

There are two layers, and both ship:

- **The composed video.** A staging script points a separate Chrome for Testing at a fictional
  local site and drives the real Graft extension. At each moment the video needs, the live page
  is frozen into `beats/<name>.html`. The story stacks those frozen pages and adds only motion:
  camera, cursor, pops, glows, typing and captions. The UI is whatever Graft draws today, so
  re-staging on `main` updates the video.
- **The raw proof take.** `graft record start|stop` films one unedited task on a clean staging
  Chrome. It is published beside the composed video, unedited, with its real duration. Graft's
  pitch is real Chrome and real sessions; a mock or a fabricated turn is a credibility bug.

`stagings/graft-watch/` is the finished example: a real chat asks Graft to watch a lamp's stock,
Graft creates the routine, and Manage shows it.

## Workflow (real app)

1. **Learn the feature.** Read the PRs and the components it touches. Write down the one thing a
   user can now do that they couldn't before, in the user's words.
2. **Write the story before any code:** who the user is, what they want, and two or three beats
   that get them there. Show it to the maintainer if the angle is a guess. Every beat must do
   something with a visible result; a beat that only scrolls is not a beat.
3. **Build and check the product.** From the repo root: `pnpm install` and `pnpm build`, then
   `graft doctor`. The staging Chrome loads `apps/chrome-extension/native-dist` and talks to the
   running daemon through the installed native host. If the native host is missing:
   `node apps/native-host/scripts/install.mjs`.
4. **Stage it.** Copy `stagings/graft-watch/` to `stagings/<slug>/` and change the data, the
   prompt and the beats.
   - `serve.mjs` starts a deterministic local site and a *separate* staging Chrome with Graft's
     extension: its own profile under `<out>/stage/chrome`, its own display (`:121` by default),
     and its own browser name. It writes `<out>/stage.json` and keeps running. Run it in the
     background or in another terminal.
   - `drive.mjs` connects over CDP, opens `chrome-extension://<id>/home.html?host=panel`, types
     the prompt like a person, waits for the chat to answer, and freezes `beats/*.html` plus
     `shots/*.png` at each step. Re-run it as often as you like.
   - The agent turn is real. Budget one paid turn per re-stage; the rendered video replays the
     frozen DOM and never calls a model again. If the feature is a watcher, the beat must show the
     routine and its schedule, not a one-off `browser.snipe`.
   - Fictional data only: a made-up shop, product, email and person. Never the user's chats, tabs,
     accounts or machine name.
   - The staging Chrome is a product window: no `--enable-automation`, no toolbar text, no test
     bar. It does carry a debugging port because the drive script must read the DOM; the *proof*
     take uses a clean profile and `graft record` instead.
   - The Graft cursor box is part of the product, not an overlay drawn by the video. To stage it,
     focus the tab and press `Alt+Shift+Space` through `xdotool` (`summonOrb(env)` in
     `stage-env.mjs`), then freeze the beat. Never draw a fake box in HTML.
5. **Create the story:** `scripts/new.sh ~/launch-videos/<slug>`, copy the beats in, and pass that
   directory as the staging's `<out>` (or copy `story.html` beside the beats). Add one
   `<iframe data-beat>` per beat and write `setup()` and `placeCursor()` (see Anatomy).
6. **Find targets** in a beat: `scripts/find.mjs <dir>/beats/<name>.html "<text>"` prints
   selectors and boxes for the elements containing that text and their clickable ancestors.
   Prefer Graft's `data-*` and `aria-label` attributes; generated class names drift.
7. **Probe** with contact sheets at every beat, fix, repeat:
   `scripts/sheet.sh ~/launch-videos/<slug> 1,4.5,8,12,16,21,26`, then read `sheet.png`. The
   times are video seconds after `Kit.timeline`, not animation seconds. Read the full-size frames
   in `probe/` to check small text. A probe takes about 2 s a frame.
8. **Render:** `scripts/render.sh ~/launch-videos/<slug> graft-<slug>` writes
   `graft-<slug>.mp4` (1920x1080, 30 fps) and `outro.png`. A 30 s video takes 3–6 minutes.
9. **Record the proof:** `scripts/proof.sh ~/launch-videos/<slug> "<the same task>"` films one
   unedited take with `graft record` and writes `proof.mp4` plus `proof.json` (duration, chat id,
   exit code, task). It refuses the `recording` profile on purpose.
10. **Hand back** with the composed video, `outro.png`, `proof.mp4` and the caption copy embedded
    (`![...](/abs/path.mp4)`), plus anything you assumed rather than verified.

The scripts need this repo's installed dependencies (`pnpm install`; `playwright-core` is in the
`browser` workspace), Chrome for Testing (`CHROME=/path` or the checkout's cache), and `ffmpeg` on
PATH. Stop `serve.mjs` with your harness's task stop, or Ctrl-C; it closes its Chrome and server.

### Staging traps

- **Never the live or recording profile.** The staging profile, display and browser name are its
  own. Do not touch `~/.cache/graft-recording-profile`, the `recording` browser, the live
  `graft-chrome` service or the daemon's logged-in user Chrome. If a take needs the user's real
  session, ask first.
- **Native messaging lives inside the profile.** Chrome finds
  `com.graft.native_host.json` under `<profile>/NativeMessagingHosts`, not the user's config.
  `prepareStaging` copies it there. No manifest means the extension opens but never reaches the
  daemon.
- **Tab placement.** Graft opens agent tabs in a background window unless `agentInFront` is on.
  For a video, set it on the staging browser only:
  `graft tool --browser launch browser_code '{"code":"await browser.settings({agentInFront:true, agentTabPlacement:\"group\", cursor:\"shown\"}); return true;"}'`.
  Turn it back off after the take if you share the daemon.
- **Graft pages are not web pages.** The full chat is `chat.html?chatId=...`, the new-chat home is
  `home.html?host=panel`, and Manage is `home.html#watches` (also `#sites`, `#models`, `#forms`,
  `#blocked`, `#learn`). The cursor box is `orb.html` inside an iframe on the page; do not try to
  drive it as a normal page.
- **The app animates itself.** Freeze a beat while a spinner or the cursor's own trail is mid-run
  and the seek can leave text invisible. Cancel the app's animations in `setup()`:
  `iframe.contentDocument.getAnimations().forEach((a) => a.cancel())`.
- **Two animations on one property fight.** Give an element one animation per property, as
  `Kit.beats` does for visibility. Never pair `Kit.show` and `Kit.hide` on one element.
- **Scroll and virtualization.** A scrolling transcript freezes at one scroll offset. Freeze at a
  viewport tall enough that the answer is in view, or scroll to the row before `saveBeat` and
  animate a reveal between beats.
- **Real turns stream.** A tool row appears before its result and the answer lands later. Wait for
  `chat.html` first, then for the text or row the beat is about, and freeze after it settles.
  A replayed turn is not a fixed timer.
- **Leaks.** Grep the beats for the real hostname, username, email, chat title and machine name
  before rendering. `snapshot.mjs` drops hidden inputs' values, which can hold local paths.
- **Only announced things.** Before showing a screen, check it ships enabled. Feature-flagged work
  stays out, even as background UI. Ask when unsure.

## What the maintainers asked for

These came from Graft's own launch and demo review (`docs/demos.md`). Each one was a real
correction.

- **It must look like the real product.** Stage the real extension and real Chrome. Rebuild a
  screen in HTML only for something a staging cannot produce, and say so at handback.
- **Punchier than the app.** Extra motion is welcome (pops, glows, punch-ins, typing), as long as
  every pixel it moves is the real UI.
- **Readable on a phone.** Captions are 40px; zoom the camera 1.5–1.9× onto what the beat is
  about. If text is under ~14px after zoom, zoom further or cut it.
- **Slow enough to follow.** Slow the key interactions to 0.6–0.8× and hold 0.8–1.5 s after each
  payoff. A viewer must see the result before the next beat starts.
- **A realistic example.** The demo has to be something a user would really do. A made-up shop
  and a real watcher beat the product's own test pages.
- **Distinct features read as distinct.** Two features get two numbered captions and two clearly
  separate payoffs, never one blended beat.
- **Brand.** Graft's mark and icon, neutral greys, orange only where the product uses it (the
  needs badge and the brand mark). No invented gradients or slogan cards.
- **Honesty.** Never claim "undetectable" or "beats Cloudflare". Watchers and replays are
  zero-model; first mapping and judgment are not. If an eval table is on screen, keep at least
  one honest red row and the real bill.
- **Fictional demo data.** A made-up shop, product, machine label and people with `@example.com`.
  No real people, teams, emails, repos, chats or the user's own threads.
- **No logo intro, no music bed, no AI voiceover.** Landscape, 30 fps, H.264 `yuv420p`, at most
  60 s so it loops on X.
- **Timing is checked, not assumed.** Typing must finish before the cursor clicks, a tooltip must
  appear before it is read, and card text must not overflow. The contact sheet catches these;
  full-size probe frames catch the rest.
- **The proof is unedited.** The composed video is the edit; `proof.mp4` is the same task, one
  take, real time, real duration. Never trim a failure out of it.

## Look

From `packages/ui/src/tokens.css`, the dark theme Graft actually draws:

- Canvas `#111111`, surface `#222222`, raised `#282828`, line `#333333`.
- Text `#ededed`, muted `#969696`, faint `#7a7a7a`.
- Accent `#ff9c00` only for the brand mark and the "needs you" badge; the UI is otherwise neutral.
- Elevation: a hairline inset, then a soft black shadow; no coloured glow.
- Fonts: Geist for UI (`geist-latin.woff2`), the system monospace for code, ports, URLs and versions.
- The page cursor is Graft's one cursor: black obsidian fill, bone outline, 16x21, nose at
  `(1.8, 1.8)`. It is not the OS arrow. The box beside it is `#141414`, radius 18, a translucent
  hairline and a soft shadow; it never dims or blurs the page.

## Anatomy of a real-app story

Everything runs on one clock in **animation seconds**. `capture.mjs` serves the directory over
HTTP, loads the beats, calls `setup()`, seeks to `layoutTime`, calls `placeCursor()`, then seeks
every animation (in the story and inside each beat) to each frame's time.

- **Canvas** 1600x900 CSS px, rendered at device scale 1.2 to 1920x1080. Beats were frozen at
  1440x720 and `.app` scales them 1.0556× into the 1520x760 window, so beat point (x, y) is
  canvas (40 + 1.0556·x, 26 + 1.0556·y).
- **Targets** are `"<beat> >> <css>"` (or `"* >> <css>"` for every beat). Prefer `data-*` and
  `aria-label`; `find.mjs` prints them. A trailing `:text(words)` keeps the matches containing
  those words, e.g. `[role=menuitem]:text(Watches)`.
- **Beat size.** Each beat records the viewport it was frozen at (`kit-viewport` meta). Size
  `.app` and its iframes to match and scale them into the 1520x760 window (1440x720 → 1.0556,
  1600x800 → .95).
- **`setup()`**: `Kit.beats([[name, at, fade?], ...])` gives each beat one visibility window.
  Then the motion, all at absolute times: `Kit.pop / rise / slide / stagger / type / press /
  punch / fadeIn / draw` animate elements inside a beat; `Kit.glow(target, at)` draws a ring on
  the story layer, so app overflow can't clip it; `Kit.anim` takes raw keyframes; `Kit.text`
  makes a static edit (say so at handback).
- **`placeCursor()`**: wrap in `Kit.measure` and call `Kit.camera(steps)` and
  `Kit.cursor("#cur", steps)` there. Both take `{ t, on|at: target, ... }` steps measured at
  `layoutTime` with the camera at rest. Pick a `layoutTime` after every entrance has finished.
  Camera steps centre `on` at screen height `y` (default 420, clear of the captions) at scale
  `s`; repeat a step to hold. Cursor clicks draw a ripple.
- **Captions** `.cap`: a numbered chip, a bold lead phrase and a muted rest. Short enough to read
  in two seconds. Play them with `Kit.captions([[selector, from, to], ...])`, which throws if two
  overlap; two captions crossfading read as garbled text.
- **Pacing**: `Kit.timeline([[realSeconds, animFrom, animTo], ...])` maps video time to animation
  time; `animFrom == animTo` holds a frame. It also sets the video length.
- **Outro** `.outro`: logo, a two-line headline, "Available now in **Graft** `<version>`",
  `github.com/gillasg/graft`. Change the headline and version, keep the rest. Hold it about 3 s.

Two animations on one property of one element fight (the later one wins for its whole fill).
Give an element one animation per property, as `Kit.beats` does for visibility.

### Mock stories

Graft has no separate mock template. If a beat truly cannot be staged (another app on the desktop,
a screen that needs a different OS), build that one screen in HTML from the real component's
strings, layout and icons, keep the same kit and cursor, and label the assumption at handback.
Never mock the chat, the side panel or the cursor box: those are the product.

## Delivery checklist

- [ ] 1920x1080, 30 fps, 20–30 s (at most 60 s), H.264 `yuv420p` (`render.sh` prints it).
- [ ] Every beat checked in a contact sheet and at full size.
- [ ] No unannounced feature, real person, real machine, email or chat on screen.
- [ ] `outro.png` exported and embedded in the reply with the video.
- [ ] `proof.mp4` is one unedited take, with the same task and the real duration (`proof.json`).
- [ ] Caption copy in the reply, plus anything assumed rather than verified.
- [ ] `scripts/install.sh` run after editing the skill, so the workspace and global copies match.
