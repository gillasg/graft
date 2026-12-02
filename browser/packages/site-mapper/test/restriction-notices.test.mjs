import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { describeError } from "@browserkit/protocol";
import {
  HumanBudget,
  applyRestrictionOverrides,
  applySavedRestrictionOverrides,
  clearBreaker,
  getBreakerState,
  pendingRestrictionNotices,
  recordChallenge,
  resetRestrictionNotices,
  restrictionStatus,
  saveRestrictionOverrides,
  setBreakerClock,
  setRestrictionClock,
  takeRestrictionNotices,
  withRestrictionNotices,
  appendRestrictionNotices,
  runSiteToolAction,
} from "../dist/index.js";
import { Challenged, SiteClient, siteMapper } from "../dist/runtime/index.js";
import { humanBudget } from "../dist/human-budget.js";
import {
  notePaceLimit,
  paceLimited,
  paceStatus,
  resetPace,
  setPaceClock,
  setPaceJitter,
  takePace,
} from "../dist/pace.js";

let now = 1_000_000;
setBreakerClock({ now: () => now });
setRestrictionClock(() => now);

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function fakeClock() {
  const clock = {
    t: 0,
    timers: [],
    now: () => clock.t,
    wait: (ms, signal) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        clock.timers.push({ at: clock.t + ms, resolve });
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    async advance(ms) {
      const end = clock.t + ms;
      for (;;) {
        await flush();
        clock.timers.sort((a, b) => a.at - b.at);
        const next = clock.timers[0];
        if (!next || next.at > end) break;
        clock.timers.shift();
        clock.t = next.at;
        next.resolve();
      }
      clock.t = end;
      await flush();
    },
  };
  return clock;
}

function noticeFor(site, code) {
  return pendingRestrictionNotices(site).find((notice) => notice.code === code);
}

test("#1: a bot challenge pauses the API and says so, with a one-call unpause", () => {
  resetRestrictionNotices();
  clearBreaker();
  recordChallenge("shop.example", { vendor: "cloudflare" });
  const notice = noticeFor("shop.example", "API_PAUSED");
  assert.ok(notice, "a tripped breaker records a notice");
  assert.equal(notice.restriction, "api-pause");
  assert.equal(notice.overridable, true);
  assert.match(notice.plainEnglish, /pausing direct API calls there for 24 hours/);
  assert.match(notice.plainEnglish, /Tell me to unpause/);
  assert.match(notice.howToOverride, /restrictions:\{unpauseApi:true\}/);
  applyRestrictionOverrides("shop.example", { unpauseApi: true });
  assert.equal(getBreakerState("shop.example"), undefined);
  assert.ok(noticeFor("shop.example", "API_UNPAUSED"), "the lift is explicit");
  clearBreaker();
});

test("#2: a volume-cap wait is announced and the cap can be removed", async () => {
  resetRestrictionNotices();
  const clock = fakeClock();
  const budget = new HumanBudget(clock);
  await budget.acquire("cap.example", { kind: "write" });
  const second = budget.acquire("cap.example", { kind: "write" });
  await clock.advance(0);
  const notice = noticeFor("cap.example", "VOLUME_CAP_WAIT");
  assert.ok(notice, "the wait is visible");
  assert.match(notice.plainEnglish, /holding this change/);
  assert.match(notice.plainEnglish, /raise or remove the cap/);
  assert.match(notice.howToOverride, /restrictions:\{volumeCap:"off"\}/);

  applyRestrictionOverrides("cap.example", { volumeCap: "off" });
  assert.equal(humanBudget.status("cap.example").bypassed, true);
  humanBudget.resetCaps("cap.example");
  budget.setBypass("cap.example", true);
  await clock.advance(1000);
  await second;
  let released = false;
  void budget.acquire("cap.example", { kind: "write" }).then(() => (released = true));
  await flush();
  assert.equal(released, true, "a lifted cap no longer waits");
});

test("#2: a user cap replaces the default and can be reset", () => {
  const budget = new HumanBudget(fakeClock());
  assert.deepEqual(budget.setCaps("raise.example", { readsPerMinute: 240, lanes: 4 }), {
    lanes: 4,
    writesPerSecond: 1,
    readsPerMinute: 240,
  });
  assert.equal(budget.setCaps("raise.example", { lanes: 8 }).lanes, 8);
  assert.deepEqual(budget.resetCaps("raise.example"), {
    lanes: 2,
    writesPerSecond: 1,
    readsPerMinute: 60,
  });
});

test("#3: pacing waits and the 10-minute 429 slowdown are announced, then lifted", async () => {
  resetRestrictionNotices();
  resetPace();
  now = 0;
  const waits = [];
  setPaceJitter(() => 1);
  setPaceClock({
    now: () => now,
    wait: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  });
  for (let i = 0; i < 5; i++) await takePace("pace.example");
  assert.equal(waits.length, 0, "the burst is free");
  await takePace("pace.example");
  assert.equal(waits.at(-1), 1000);
  const pacing = noticeFor("pace.example", "API_PACING");
  assert.ok(pacing);
  assert.match(pacing.plainEnglish, /slowing API calls/);
  assert.match(pacing.howToOverride, /restrictions:\{pace/);

  notePaceLimit("pace.example");
  const slowdown = noticeFor("pace.example", "RATE_LIMIT_SLOWDOWN");
  assert.ok(slowdown);
  assert.match(slowdown.plainEnglish, /halving API calls/);
  assert.equal(paceLimited("pace.example"), true);

  applyRestrictionOverrides("pace.example", {
    pace: { perSecond: 10, burst: 10 },
    clear429: true,
  });
  assert.equal(paceLimited("pace.example"), false);
  assert.equal(paceStatus("pace.example").perSecond, 10);
  assert.ok(noticeFor("pace.example", "PACING_SET"));
  assert.ok(noticeFor("pace.example", "SLOWDOWN_CLEARED"));
  resetPace();
});

function modelFor(site) {
  return {
    version: 1,
    site,
    title: site,
    generatedAt: "2026-11-11T00:00:00.000Z",
    origins: [`https://${site}`],
    security: [],
    operations: [
      {
        id: "save",
        method: "POST",
        origin: `https://${site}`,
        path: "/save",
        kind: "rest",
        params: [],
        responses: {},
        role: "action",
        security: [],
        dependencies: [],
        confidence: 1,
        bucket: "high",
        flags: [],
        sampleCount: 0,
        sources: [],
        pageUrls: [],
        samples: [],
      },
    ],
    pages: [],
    channels: [],
    components: {},
    noise: [],
    stats: { exchanges: 0, kept: 0, captures: [] },
  };
}

function writeClient(site, status = 200) {
  return new SiteClient(modelFor(site), {
    transport: "page",
    transports: {
      page: { name: "page", send: async () => ({ status, headers: {}, json: { ok: true } }) },
      direct: { name: "direct", send: async () => ({ status, headers: {}, json: { ok: true } }) },
    },
  });
}

test("#5: a write in the visible page says why, and asks for no second confirmation", async () => {
  resetRestrictionNotices();
  const api = writeClient("write.example");
  await api.write("save", {});
  const notice = noticeFor("write.example", "VISIBLE_PAGE_WRITE");
  assert.ok(notice);
  assert.equal(notice.restriction, "visible-page-write");
  assert.equal(notice.overridable, false);
  assert.match(notice.plainEnglish, /visible tab/);
  assert.match(notice.plainEnglish, /not waiting for another confirmation/);
});

test("the restrictions action lifts a pause, and a per-call option sets the pace", async () => {
  resetRestrictionNotices();
  clearBreaker();
  recordChallenge("action.example", { vendor: "akamai" });
  const status = await runSiteToolAction("restrictions", {
    site: "action.example",
    restrictions: { unpauseApi: true },
    persist: false,
  });
  assert.equal(status.site, "action.example");
  assert.equal(status.api.paused, false);
  assert.equal(getBreakerState("action.example"), undefined);

  const api = await siteMapper("option.example", {
    model: modelFor("option.example"),
    restrictions: { pace: { perSecond: 7, burst: 3 } },
  });
  assert.equal(api.site, "option.example");
  assert.equal(paceStatus("option.example").perSecond, 7);
  resetPace();
  clearBreaker();
});

test("notices ride on a tool answer and on a failure, then clear", () => {
  resetRestrictionNotices();
  recordChallenge("ride.example", { vendor: "datadome" });
  const notices = pendingRestrictionNotices("ride.example");
  assert.deepEqual(withRestrictionNotices("ride.example", { rows: [] }), {
    rows: [],
    restrictionNotices: notices,
  });
  assert.deepEqual(takeRestrictionNotices("ride.example"), []);
  assert.deepEqual(withRestrictionNotices("ride.example", [1]), [1]);

  resetRestrictionNotices();
  recordChallenge("fail.example", { vendor: "akamai" });
  const error = appendRestrictionNotices("fail.example", new Error("A call failed"));
  assert.match(error.message, /RestrictionNotices: API_PAUSED/);
  assert.match(error.message, /pausing direct API calls/);
  clearBreaker();
});

test("a saved override is shared across processes and unpauses only an older trip", async () => {
  const root = await mkdtemp(join(tmpdir(), "restrictions-"));
  const previous = process.env.SITE_TO_API_HOME;
  process.env.SITE_TO_API_HOME = root;
  try {
    resetRestrictionNotices();
    clearBreaker();
    now = Date.now();
    recordChallenge("saved.example", { vendor: "perimeterx" });
    await saveRestrictionOverrides("saved.example", {
      unpauseApi: true,
      volumeCap: { readsPerMinute: 120, lanes: 3 },
      pace: { perSecond: 3 },
    });
    await applySavedRestrictionOverrides("saved.example");
    assert.equal(getBreakerState("saved.example"), undefined, "the older pause is lifted");
    const status = await restrictionStatus("saved.example");
    assert.equal(status.volumeCap.readsPerMinute, 120);
    assert.equal(status.volumeCap.lanes, 3);
    assert.equal(status.pacing.perSecond, 3);
    assert.ok(status.overrides.unpauseRequestedAt);

    now += 1000;
    recordChallenge("saved.example", { vendor: "cloudflare" });
    await applySavedRestrictionOverrides("saved.example");
    assert.ok(getBreakerState("saved.example"), "a new bot check pauses again");
    clearBreaker();
  } finally {
    if (previous === undefined) delete process.env.SITE_TO_API_HOME;
    else process.env.SITE_TO_API_HOME = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("guarded stops explain themselves in plain English (#4, #6, #7, #8)", () => {
  const bot = describeError("BOT_WALL", "cloudflare challenge");
  assert.match(bot, /Plain: .*human check/);
  const privateNetwork = describeError("SITE_BLOCKED", "PRIVATE_NETWORK: 10.0.0.1");
  assert.match(privateNetwork, /Plain: .*private or local network/);
  const blocked = describeError("SITE_BLOCKED", "the user blocked shop.example");
  assert.match(blocked, /Plain: .*off limits/);
  const timeout = describeError("TIMEOUT", "the step took too long");
  assert.match(timeout, /Plain: .*time limit or a per-run cap/);
  const challenged = new Challenged(
    "search",
    { status: 403, headers: {}, text: "" },
    { vendor: "cloudflare", evidence: "cf-mitigated: challenge" },
  );
  assert.match(challenged.message, /Tell the user in plain words/);
});
