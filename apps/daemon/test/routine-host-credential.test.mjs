import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentVault, OsKeychain } from "@browserkit/credentials";
import { fakeKeychain } from "@browserkit/credentials/testing";
import { RoutineScheduler } from "../dist/routine-scheduler.js";

// A routine check may sign in; its recorded outcome (the value or error the run keeps) must not
// contain the password.

const PASSWORD = "routine-host-credential-secret";

test("a routine check's recorded outcome never carries the credential", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "graft-check-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const previous = process.env.BROWSERKIT_HOME;
  process.env.BROWSERKIT_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.BROWSERKIT_HOME;
    else process.env.BROWSERKIT_HOME = previous;
  });
  await fakeKeychain(t);
  await new AgentVault(home, new OsKeychain({ directory: home })).grant({
    host: "https://shop.example/",
    username: "me@example.com",
    password: PASSWORD,
  });
  let credential;
  const scheduler = new RoutineScheduler(
    {},
    {},
    {
      browserForChat: () => undefined,
      pinChat: () => undefined,
      closeChatTabs: () => undefined,
      async execute(_realm, _id, input) {
        credential = await input.codeCell.onCall({
          credential: "login",
          url: "https://shop.example/",
        });
        return JSON.stringify({ value: true });
      },
    },
  );
  const routine = {
    routineId: "00000000-0000-4000-8000-000000000001",
    chatId: "00000000-0000-4000-8000-000000000002",
    check: "await bu.signIn()",
    sites: [],
  };

  const result = await scheduler["runCheck"](routine, "check-1");

  assert.equal(credential.logins[0]?.password, PASSWORD, "the engine got the real login");
  assert.deepEqual(result, { met: true, value: true });
  assert.ok(!JSON.stringify(result).includes(PASSWORD), "the recorded outcome kept none of it");
});
