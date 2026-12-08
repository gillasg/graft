// workflow(spec) in a browser_code realm: phases run in order, parallel() keeps input order and
// isolates failures, and timeouts, cancellation, schema and size caps fail only the agent at fault.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { browserWorkflowApi, WORKFLOW_LIMITS } from "../dist/code-api-workflow.js";
import { HELP_TOPICS } from "../dist/code-api-help.js";

function realm(decide) {
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    AbortController,
    Promise,
    browser: { decide: decide ?? (async (q, o) => ({ choice: o.choices[0], q })) },
  });
  vm.runInContext(browserWorkflowApi, context);
  return (source) => vm.runInContext(source, context);
}
const plain = (value) => JSON.parse(JSON.stringify(value));

test("phases run in order and each sees earlier results", async () => {
  const run = realm();
  const out = plain(
    await run(`workflow({meta: {task: 't'}, phases: [
      {name: 'find', run: async (w) => [1, 2, 3]},
      {name: 'sum', run: async (w) => w.results.find.reduce((a, b) => a + b, 0)},
    ]})`),
  );
  assert.equal(out.ok, true);
  assert.deepEqual(out.results, { find: [1, 2, 3], sum: 6 });
  assert.deepEqual(out.meta, { task: "t" });
});

test("parallel keeps input order, caps concurrency and isolates failures", async () => {
  const run = realm();
  const out = plain(
    await run(`var live = 0, peak = 0;
    workflow(async (w) => w.parallel([0, 1, 2, 3, 4, 5].map((i) => () => w.agent(async () => {
      live++; peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 10 * (6 - i)));
      live--;
      if (i === 2) throw new Error('boom');
      return i * 10;
    })), {concurrency: 2})).then((r) => Object.assign(r, {peak}))`),
  );
  assert.equal(out.ok, true);
  assert.equal(out.peak, 2);
  assert.deepEqual(
    out.results.main.map((r) => (r.ok ? r.value : r.error)),
    [0, 10, "boom", 30, 40, 50],
  );
});

test("an agent past its timeout fails alone", async () => {
  const run = realm();
  const out = plain(
    await run(`workflow(async (w) => w.parallel([
      () => w.agent(() => new Promise(() => {}), {name: 'stuck', timeoutMs: 20}),
      () => w.agent(async () => 'fine'),
    ]))`),
  );
  assert.match(out.results.main[0].error, /WORKFLOW_TIMEOUT: stuck/);
  assert.deepEqual(out.results.main[1], { ok: true, value: "fine" });
});

test("cancel stops the agents still waiting and later phases", async () => {
  const run = realm();
  const out = plain(
    await run(`workflow({phases: [
      {name: 'a', run: async (w) => w.parallel([
        () => w.agent(() => new Promise(() => {}), {name: 'slow', timeoutMs: 5000}),
        async () => { w.cancel(); return 'cancelled it'; },
      ])},
      {name: 'b', run: async () => 'never'},
    ]})`),
  );
  assert.equal(out.ok, false);
  assert.match(out.results.a[0].error, /WORKFLOW_CANCELLED/);
  assert.match(out.error, /WORKFLOW_CANCELLED: phase b/);
  assert.equal(out.results.b, undefined);
});

test("a thrown phase reports the failed phase and keeps earlier results", async () => {
  const run = realm();
  const out = plain(
    await run(
      `workflow({phases: [{name: 'a', run: async () => 1}, {name: 'b', run: async () => { throw new Error('bad'); }}]})`,
    ),
  );
  assert.equal(out.ok, false);
  assert.equal(out.failedPhase, "b");
  assert.deepEqual(out.results, { a: 1 });
});

test("schema, output size and agent count are enforced", async () => {
  const run = realm();
  const out = plain(
    await run(`workflow(async (w) => w.parallel([
      () => w.agent(async () => ({title: 'x', price: 3}), {schema: {title: 'string', price: 'number'}}),
      () => w.agent(async () => ({title: 'x'}), {schema: {title: 'string', price: 'number'}}),
      () => w.agent(async () => ({title: 1}), {schema: {title: 'string'}}),
      () => w.agent(async () => 'x'.repeat(${WORKFLOW_LIMITS.maxOutputBytes + 1})),
    ]))`),
  );
  const [good, missing, wrong, big] = out.results.main;
  assert.deepEqual(good.value, { title: "x", price: 3 });
  assert.match(missing.error, /WORKFLOW_SCHEMA: missing price/);
  assert.match(wrong.error, /title is number, expected string/);
  assert.match(big.error, /WORKFLOW_OUTPUT/);
  const many = plain(
    await run(
      `workflow(async (w) => w.parallel(Array.from({length: 33}, () => () => w.agent(async () => 1)), {concurrency: 8}))`,
    ),
  );
  assert.equal(many.results.main.filter((r) => r.ok).length, WORKFLOW_LIMITS.maxAgents);
  assert.match(many.results.main[32].error, /WORKFLOW_LIMIT/);
});

test("a question agent goes to browser.decide; a bare prompt is refused", async () => {
  const run = realm();
  const out = plain(
    await run(`workflow(async (w) => w.parallel([
      () => w.agent('In stock?', {choices: ['yes', 'no']}),
      () => w.agent('free text'),
    ]))`),
  );
  assert.equal(out.results.main[0].value.choice, "yes");
  assert.match(out.results.main[1].error, /INVALID_INPUT/);
});

test("help('workflow') documents the runner", () => {
  assert.match(HELP_TOPICS.workflow, /w\.parallel/);
  assert.match(HELP_TOPICS.parallel, /help\('workflow'\)/);
});
