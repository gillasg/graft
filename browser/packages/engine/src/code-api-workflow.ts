// workflow(spec): a small deterministic runner for fanning browser or research sub-tasks out across
// tabs or stages inside one browser_code cell. A spec is {meta, phases: [{name, run}]} or an async
// function given the helpers. Each agent runs with its own timeout and its failure is kept as
// {ok: false, error} so one bad tab never sinks the rest; results come back in input order.
// Limits: 32 agents per workflow, concurrency up to 8, 45 s per agent, 64 KB of JSON per result.

export const WORKFLOW_LIMITS = {
  maxAgents: 32,
  maxConcurrency: 8,
  defaultConcurrency: 4,
  agentTimeoutMs: 45000,
  maxOutputBytes: 65536,
} as const;

export const browserWorkflowApi = `
var __wfLimits = ${JSON.stringify(WORKFLOW_LIMITS)};
function __wfError(code, message) { var e = new Error(code + ': ' + message); e.code = code; return e; }
function __wfSize(value) {
  var text;
  try { text = JSON.stringify(value === undefined ? null : value); } catch (e) { throw __wfError('WORKFLOW_OUTPUT', 'result is not JSON'); }
  if (text.length > __wfLimits.maxOutputBytes) throw __wfError('WORKFLOW_OUTPUT', 'result is ' + text.length + ' bytes; the cap is ' + __wfLimits.maxOutputBytes);
  return value;
}
function __wfSchema(value, schema) {
  if (!schema) return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw __wfError('WORKFLOW_SCHEMA', 'structured output must be an object');
  for (var key of Object.keys(schema)) {
    var want = schema[key];
    var have = Array.isArray(value[key]) ? 'array' : value[key] === null ? 'null' : typeof value[key];
    if (have === 'undefined') throw __wfError('WORKFLOW_SCHEMA', 'missing ' + key);
    if (want && want !== 'any' && want !== have) throw __wfError('WORKFLOW_SCHEMA', key + ' is ' + have + ', expected ' + want);
  }
  return value;
}
function __wfTimeout(promise, ms, name, signal) {
  return new Promise((resolve, reject) => {
    var timer = setTimeout(() => reject(__wfError('WORKFLOW_TIMEOUT', name + ' took longer than ' + ms + ' ms')), ms);
    var onAbort = () => reject(__wfError('WORKFLOW_CANCELLED', name + ' was cancelled'));
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, {once: true}); }
    Promise.resolve(promise).then(resolve, reject).finally(() => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    });
  });
}
async function __wfTask(task, options) {
  if (typeof task === 'function') return task(options);
  if (typeof task === 'string' && (options.choices || options.score || options.verdict)) return browser.decide(task, options);
  throw __wfError('INVALID_INPUT', 'agent(task) takes an async function, or a question with {choices} or {score}');
}
function __wfRun(state) {
  async function agent(task, options = {}) {
    var name = String(options.name || 'agent-' + (state.count + 1));
    if (state.count >= __wfLimits.maxAgents) throw __wfError('WORKFLOW_LIMIT', 'more than ' + __wfLimits.maxAgents + ' agents');
    if (state.signal.aborted) throw __wfError('WORKFLOW_CANCELLED', name + ' was cancelled');
    state.count += 1;
    var ms = Math.min(Number(options.timeoutMs) || __wfLimits.agentTimeoutMs, 600000);
    var started = Date.now();
    var run = __wfTask(task, Object.assign({}, options, {signal: state.signal}));
    var value = await __wfTimeout(run, ms, name, state.signal);
    value = __wfSize(__wfSchema(value, options.schema));
    state.log.push({phase: state.phase, agent: name, ms: Date.now() - started});
    return value;
  }
  async function parallel(thunks, options = {}) {
    if (!Array.isArray(thunks)) throw __wfError('INVALID_INPUT', 'parallel takes an array of functions');
    var limit = Math.max(1, Math.min(Number(options.concurrency) || __wfLimits.defaultConcurrency, __wfLimits.maxConcurrency));
    var out = new Array(thunks.length);
    var next = 0;
    async function lane() {
      while (next < thunks.length) {
        var index = next++;
        try { out[index] = {ok: true, value: await thunks[index]()}; }
        catch (e) { out[index] = {ok: false, error: String(e && e.message || e)}; }
      }
    }
    await Promise.all(Array.from({length: Math.min(limit, thunks.length)}, lane));
    return out;
  }
  return {agent, parallel};
}
async function workflow(spec, options = {}) {
  var controller = new AbortController();
  if (options.signal) options.signal.addEventListener('abort', () => controller.abort(), {once: true});
  var state = {count: 0, phase: null, log: [], signal: controller.signal};
  var tools = __wfRun(state);
  var meta = Object.assign({}, typeof spec === 'object' && spec.meta || {});
  var phases = typeof spec === 'function' ? [{name: 'main', run: spec}] : (spec && spec.phases) || [];
  var results = {};
  var ctx = {meta, results, agent: tools.agent, parallel: tools.parallel, cancel: () => controller.abort(), signal: controller.signal};
  ctx.phase = async (name, run) => {
    if (controller.signal.aborted) throw __wfError('WORKFLOW_CANCELLED', 'phase ' + name + ' was cancelled');
    state.phase = String(name);
    results[name] = await run(ctx);
    return results[name];
  };
  var total = Math.min(Number(options.timeoutMs) || 300000, 600000);
  var timer = setTimeout(() => controller.abort(), total);
  try {
    for (var p of phases) await ctx.phase(p.name, p.run);
    return {ok: true, meta, results, agents: state.count, log: state.log};
  } catch (e) {
    return {ok: false, meta, results, agents: state.count, log: state.log, error: String(e && e.message || e), failedPhase: state.phase};
  } finally { clearTimeout(timer); }
}
`;
