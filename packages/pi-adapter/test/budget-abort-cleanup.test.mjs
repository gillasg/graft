// A run that hits its minute budget is killed in place: no Stop reaches ChatService, so nothing
// closed the tabs it opened. The macOS soak's 6-minute chat left two tabs behind this way.
import assert from "node:assert/strict";
import test from "node:test";
import { useBudgetAborts, watchBudget } from "../dist/run-budget.js";

function fakeSession() {
  let listener = () => undefined;
  const aborts = [];
  return {
    aborts,
    subscribe(fn) {
      listener = fn;
      return () => undefined;
    },
    steer() {},
    abort() {
      aborts.push(Date.now());
    },
    getActiveToolNames() {
      return ["browser_code"];
    },
    setActiveToolsByName() {},
    emit(event) {
      listener(event);
    },
    agent: {},
  };
}

test("the budget abort tells the host to clean up the chat's tabs, exactly once", () => {
  const closed = [];
  useBudgetAborts((chatId) => closed.push(chatId));
  try {
    let now = 0;
    const session = fakeSession();
    watchBudget(session, { maxMinutes: 1 }, "chat-timeout", () => now);
    // The limit is reached: the agent is told to answer in this turn.
    now = 60_000;
    session.emit({ type: "message_end" });
    assert.equal(session.aborts.length, 0, "the warning comes before the abort");
    // Two more steps and the run is killed; the host closes its tabs the same moment.
    session.emit({ type: "tool_execution_end" });
    session.emit({ type: "tool_execution_end" });
    session.emit({ type: "tool_execution_end" });
    assert.equal(session.aborts.length, 1);
    assert.deepEqual(closed, ["chat-timeout"]);
    // Later ticks and events never run the cleanup again.
    session.emit({ type: "tool_execution_end" });
    session.emit({ type: "tool_execution_end" });
    assert.deepEqual(closed, ["chat-timeout"]);
  } finally {
    useBudgetAborts(undefined);
  }
});

test("a run with no budget never reports an abort", () => {
  const closed = [];
  useBudgetAborts((chatId) => closed.push(chatId));
  try {
    const session = fakeSession();
    watchBudget(session, {}, "chat-no-budget", () => 0);
    session.emit({ type: "tool_execution_end" });
    session.emit({ type: "message_end" });
    assert.deepEqual(closed, []);
    assert.equal(session.aborts.length, 0);
  } finally {
    useBudgetAborts(undefined);
  }
});
