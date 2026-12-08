// Batch 2, MyAnimeList: a sign-up fill failed with TARGET_BLOCKED: covered by dialog "Privacy".
// A cookie or privacy notice in the way is closed once and the step runs again.
import assert from "node:assert/strict";
import test from "node:test";
import { browserMediaChallengesApi } from "../dist/code-api-media-challenges.js";

const start = browserMediaChallengesApi.indexOf("var __CONSENT_COVER");
const end = browserMediaChallengesApi.indexOf("// A short page that is still checking");
const make = (dismiss) =>
  new Function(
    "__dismissOverlays",
    `${browserMediaChallengesApi.slice(start, end)}\nreturn __pastConsent;`,
  )(dismiss);

const blocked = new Error(
  'TARGET_BLOCKED: Can\'t reach the field: covered by dialog "Privacy". Close it first, or pass {force: true}.',
);
// A click that a privacy dialog covers now fails with the typed cover error.
const blockedClick = new Error(
  'ELEMENT_OBSCURED: Obscured by another element: covered by dialog "Privacy"; its fields: "Email". Act inside it (bu.state() lists its ids) or close it first; {force: true} skips this check.',
);
const fill = { op: "fill", target: { tabId: 1 }, value: "x" };

test("a privacy notice over a fill is closed once and the fill runs again", async () => {
  let runs = 0;
  let dismissed = 0;
  const pastConsent = make(
    async () => (dismissed++, { dismissed: [{ kind: "cookie", clicked: "Reject all" }] }),
  );
  const result = await pastConsent(fill, async () => {
    if (runs++ === 0) throw blocked;
    return { ok: true };
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(runs, 2);
  assert.equal(dismissed, 1);
});

test("a privacy notice over a click is closed once and the click runs again", async () => {
  let runs = 0;
  let dismissed = 0;
  const pastConsent = make(
    async () => (dismissed++, { dismissed: [{ kind: "cookie", clicked: "Reject all" }] }),
  );
  const result = await pastConsent({ op: "click", target: { tabId: 1 } }, async () => {
    if (runs++ === 0) throw blockedClick;
    return { ok: true };
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(runs, 2);
  assert.equal(dismissed, 1);
});

test("other covers, reads, and notices that would not close still fail as before", async () => {
  const pastConsent = make(async () => ({ dismissed: [] }));
  await assert.rejects(
    pastConsent(fill, async () => {
      throw blocked;
    }),
    /Privacy/,
  );
  const other = new Error('TARGET_BLOCKED: covered by dialog "Choose a plan"');
  const never = make(async () => assert.fail("not a consent notice"));
  await assert.rejects(
    never(fill, async () => {
      throw other;
    }),
    /Choose a plan/,
  );
  await assert.rejects(
    never({ op: "evaluate", target: { tabId: 1 } }, async () => {
      throw blocked;
    }),
    /Privacy/,
  );
});
