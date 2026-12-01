import { spawn } from "node:child_process";

export function parseJsonRpcLines(text) {
  const messages = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      messages.push(JSON.parse(line));
    } catch {
      // Ignore non-JSON diagnostic noise on the stream.
    }
  }
  return messages;
}

export function parseMcpHttpResponse(status, contentType, bodyText) {
  if (status === 202 || status === 204 || !bodyText.trim()) return null;
  const mime = String(contentType ?? "").toLowerCase();
  if (mime.includes("text/event-stream")) {
    const messages = [];
    for (const line of bodyText.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      messages.push(JSON.parse(payload));
    }
    return messages.find((item) => item.id !== undefined) ?? messages[0] ?? null;
  }
  return JSON.parse(bodyText);
}

function attachLineReader(stream, onMessage) {
  let buffer = "";
  stream.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const idx = buffer.indexOf("\n");
      if (idx < 0) break;
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line));
      } catch {
        // Skip non-JSON lines.
      }
    }
  });
}

export function createStdioMcpClient({ command, args, env, cwd }) {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env, cwd });
  const pending = new Map();
  let stderr = "";
  let nextId = 1;

  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  attachLineReader(child.stdout, (msg) => {
    if (msg.id === undefined) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
    else entry.resolve(msg.result);
  });

  function request(method, params = {}, timeoutMs = 30_000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP stdio timeout on ${method}: ${stderr.slice(-300)}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  function notify(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async function close() {
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer);
      reject(new Error("MCP stdio client closed"));
    }
    pending.clear();
    child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }

  return { request, notify, close, getStderr: () => stderr };
}

export function createHttpMcpClient({ url, token }) {
  let sessionId;
  let nextId = 1;

  async function post(payload, timeoutMs = 30_000) {
    const headers = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    };
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: globalThis.AbortSignal?.timeout(timeoutMs),
    });
    const nextSession = res.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const text = await res.text();
    const body = parseMcpHttpResponse(res.status, res.headers.get("content-type"), text);
    return { status: res.status, body, raw: text };
  }

  async function request(method, params = {}, timeoutMs = 30_000) {
    const id = nextId++;
    const res = await post({ jsonrpc: "2.0", id, method, params }, timeoutMs);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} on ${method}`);
    }
    if (res.body?.error) {
      throw new Error(res.body.error.message ?? JSON.stringify(res.body.error));
    }
    return res.body?.result;
  }

  async function notify(method, params = {}) {
    await post({ jsonrpc: "2.0", method, params });
  }

  async function close() {
    if (!sessionId) return;
    await fetch(url, {
      method: "DELETE",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        "mcp-session-id": sessionId,
      },
    }).catch(() => undefined);
  }

  return { post, request, notify, close, getSessionId: () => sessionId };
}
