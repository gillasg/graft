// graft mcp webmcp: the page functions run against a fake page in a vm context (as page.evaluate
// would run them), and the bridge runs over a fake cell runner, so nothing opens Chrome.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { WebMcpBridge, checkPageTool, handleWebMcp, validateInput } from "../dist/mcp-webmcp.js";
import { installModelContextShim, readPageTools, runPageTool } from "../dist/webmcp-page.js";

function fakePage() {
  const navigator = { userAgent: "x" };
  const context = vm.createContext({ navigator, location: { href: "https://shop.test/" } });
  return {
    navigator,
    context,
    // Like CDP, a value crosses back as JSON (and a promise is awaited first).
    evaluate: async (fn, arg) => {
      const value = await vm.runInContext(
        `(${fn.toString()})(${JSON.stringify(arg ?? null)})`,
        context,
      );
      return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    },
  };
}

// A cell runner that understands the bridge's two shapes: page.evaluate and siteMapper.call.
function runnerFor(page, siteCalls = []) {
  return async (code) => {
    const evaluate = /p\.evaluate\(([\s\S]*), (.*)\);$/.exec(code);
    if (evaluate) return page.evaluate({ toString: () => evaluate[1] }, JSON.parse(evaluate[2]));
    const call = /siteMapper\.call\((.*)\);$/.exec(code);
    if (call) {
      siteCalls.push(JSON.parse(`[${call[1]}]`));
      return { ok: true };
    }
    throw new Error(`unexpected cell: ${code}`);
  };
}

test("reading a page with no WebMCP defines nothing (stealth neutral)", async () => {
  const page = fakePage();
  const before = Object.getOwnPropertyNames(page.navigator);
  const globals = vm.runInContext("Object.getOwnPropertyNames(globalThis).sort()", page.context);
  const read = await page.evaluate(readPageTools);
  assert.deepEqual(read, { webmcp: false, listable: false, tools: [], url: "https://shop.test/" });
  assert.deepEqual(Object.getOwnPropertyNames(page.navigator), before);
  assert.deepEqual(
    vm.runInContext("Object.getOwnPropertyNames(globalThis).sort()", page.context),
    globals,
  );
  await assert.rejects(
    page.evaluate(runPageTool, { name: "x", input: "{}" }),
    /WEBMCP_UNAVAILABLE/,
  );
});

test("the opt-in shim uses only the standard names and captures registered tools", async () => {
  const page = fakePage();
  assert.deepEqual((await page.evaluate(installModelContextShim)).added, [
    "modelContext",
    "modelContextTesting",
  ]);
  assert.deepEqual(
    Object.keys(page.navigator),
    ["userAgent"],
    "added properties are not enumerable",
  );
  vm.runInContext(
    `navigator.modelContext.registerTool({name: "add_to_cart", description: "Add an item",
       inputSchema: {type: "object", properties: {sku: {type: "string"}, qty: {type: "integer"}}, required: ["sku"]},
       execute: async ({sku, qty}) => ({added: sku, qty: qty ?? 1})});`,
    page.context,
  );
  const read = await page.evaluate(readPageTools);
  assert.equal(read.webmcp, true);
  assert.deepEqual(
    read.tools.map((tool) => tool.name),
    ["add_to_cart"],
  );
  const out = await page.evaluate(runPageTool, { name: "add_to_cart", input: '{"sku":"A1"}' });
  assert.deepEqual(JSON.parse(out), { added: "A1", qty: 1 });
  assert.deepEqual(
    (await page.evaluate(installModelContextShim)).added,
    [],
    "a second install adds nothing",
  );
});

test("provideContext replaces the tool set", async () => {
  const page = fakePage();
  await page.evaluate(installModelContextShim);
  vm.runInContext(
    `navigator.modelContext.registerTool({name: "old", execute: () => 1});
     navigator.modelContext.provideContext({tools: [{name: "a", execute: () => 1}, {name: "b", execute: () => 2}]});`,
    page.context,
  );
  assert.deepEqual(
    (await page.evaluate(readPageTools)).tools.map((tool) => tool.name),
    ["a", "b"],
  );
});

test("page tool definitions are checked; bad ones are dropped with a reason", () => {
  assert.equal(
    checkPageTool({ name: "ok", description: "", inputSchema: '{"type":"object"}' }).name,
    "page_ok",
  );
  assert.match(checkPageTool({ name: "bad name!", description: "" }).reason, /name/);
  assert.match(checkPageTool({ name: "x", description: "", inputSchema: "{" }).reason, /JSON/);
  assert.match(
    checkPageTool({ name: "x", description: "", inputSchema: '{"type":"string"}' }).reason,
    /object/,
  );
});

test("inputs are validated against the schema", () => {
  const schema = {
    type: "object",
    properties: {
      sku: { type: "string" },
      qty: { type: "integer" },
      size: { enum: ["S", "M"] },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["sku"],
  };
  assert.deepEqual(validateInput(schema, { sku: "A", qty: 2, size: "M", tags: ["x"] }), []);
  assert.deepEqual(validateInput(schema, { qty: 1.5, size: "XL", tags: [1] }), [
    "input.sku is required",
    "input.qty is number, not integer",
    'input.size is not one of ["S","M"]',
    "input.tags[0] is integer, not string",
  ]);
});

test("the bridge lists page tools and routes calls to the page; bad input never runs", async () => {
  const page = fakePage();
  await page.evaluate(installModelContextShim);
  vm.runInContext(
    `globalThis.calls = 0; navigator.modelContext.registerTool({name: "search", description: "Search",
       inputSchema: {type: "object", properties: {q: {type: "string"}}, required: ["q"]},
       execute: ({q}) => { calls += 1; return {results: [q]}; }});
     navigator.modelContext.registerTool({name: "bad name", execute: () => 1});`,
    page.context,
  );
  const bridge = new WebMcpBridge(runnerFor(page));
  const listed = await handleWebMcp(bridge, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.deepEqual(
    listed.result.tools.map((tool) => tool.name),
    ["page_search"],
  );
  assert.deepEqual(
    bridge.dropped.map((item) => item.name),
    ["bad name"],
  );
  const ok = await handleWebMcp(bridge, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "page_search", arguments: { q: "tea" } },
  });
  assert.deepEqual(JSON.parse(ok.result.content[0].text), { results: ["tea"] });
  const bad = await handleWebMcp(bridge, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "page_search", arguments: {} },
  });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /INVALID_INPUT: input.q is required/);
  assert.equal(vm.runInContext("calls", page.context), 1);
  const unknown = await handleWebMcp(bridge, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "nope" },
  });
  assert.match(unknown.result.content[0].text, /UNKNOWN_TOOL/);
});

test("--shim installs before reading; without it the page stays untouched", async () => {
  const page = fakePage();
  await new WebMcpBridge(runnerFor(page)).list();
  assert.equal("modelContext" in page.navigator, false);
  await new WebMcpBridge(runnerFor(page), { shim: true }).list();
  assert.equal("modelContext" in page.navigator, true);
});

test("initialize, ping and unknown methods", async () => {
  const bridge = new WebMcpBridge(runnerFor(fakePage()));
  const init = await handleWebMcp(bridge, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {},
  });
  assert.equal(init.result.capabilities.tools.listChanged, true);
  assert.deepEqual(
    (await handleWebMcp(bridge, { jsonrpc: "2.0", id: 2, method: "ping" })).result,
    {},
  );
  assert.equal(
    (await handleWebMcp(bridge, { jsonrpc: "2.0", id: 3, method: "x/y" })).error.code,
    -32601,
  );
  assert.equal(
    await handleWebMcp(bridge, { jsonrpc: "2.0", method: "notifications/initialized" }),
    undefined,
  );
});

test("a site's mapped operations become site_ tools routed through siteMapper.call", async () => {
  const calls = [];
  const models = async (site) => ({
    site,
    operations: [
      {
        id: "searchProducts",
        summary: "Search",
        method: "GET",
        path: "/api/s",
        role: "read",
        params: [{ name: "q", in: "query", required: true, schema: { type: "string" } }],
      },
      { id: "login", method: "POST", path: "/login", role: "auth", params: [] },
    ],
  });
  const bridge = new WebMcpBridge(runnerFor(await fakePage(), calls), {
    site: "shop.test",
    models,
  });
  const tools = await bridge.list();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["site_searchProducts"],
    "auth operations stay hidden",
  );
  assert.deepEqual(tools[0].inputSchema.required, ["q"]);
  const bad = await bridge.call("site_searchProducts", {});
  assert.equal(bad.isError, true);
  await bridge.call("site_searchProducts", { q: "tea" });
  assert.deepEqual(calls, [["shop.test", "searchProducts", { q: "tea" }]]);
});
