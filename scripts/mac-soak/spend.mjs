export const INR_PER_USD = 96;

export const MODEL_PRICING = {
  "google/gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
  "google/gemini-4-argon": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 0 },
  "google/gemini-4-carbon": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 0 },
  "google/gemini-4-neon": { input: 3.0, output: 15.0, cacheRead: 0.15, cacheWrite: 0 },
  "google/gemini-3.5-flash": { input: 1.5, output: 9.0, cacheRead: 0.15, cacheWrite: 0 },
};

const DEFAULT_PRICE = MODEL_PRICING["google/gemini-4-hydrogen"];

function roundUsd(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundInr(value) {
  return Math.round(value * 10_000) / 10_000;
}

export function priceForModel(modelId) {
  if (!modelId) return DEFAULT_PRICE;
  if (MODEL_PRICING[modelId]) return MODEL_PRICING[modelId];
  const bare = modelId.includes("/") ? modelId.split("/").slice(1).join("/") : modelId;
  return MODEL_PRICING[bare] ?? DEFAULT_PRICE;
}

export function calculateCostUsd(usage, modelId) {
  if (typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost > 0) {
    return roundUsd(usage.cost);
  }
  const price = priceForModel(modelId);
  const input = Number(usage.input ?? 0);
  const cached = Number(usage.cached ?? usage.cacheRead ?? 0);
  const cacheWrite = Number(usage.cacheWrite ?? 0);
  const output = Number(usage.output ?? 0);
  const usd =
    (input * price.input +
      cached * price.cacheRead +
      cacheWrite * price.cacheWrite +
      output * price.output) /
    1_000_000;
  return roundUsd(usd);
}

export function normalizeGeminiUsage(usageMetadata, modelId = "google/gemini-4-hydrogen") {
  const meta = usageMetadata ?? {};
  const prompt = Number(meta.promptTokenCount ?? 0);
  const cached = Number(meta.cachedContentTokenCount ?? 0);
  const input = Math.max(0, prompt - cached);
  const output = Number(meta.candidatesTokenCount ?? 0) + Number(meta.thoughtsTokenCount ?? 0);
  return {
    model: modelId,
    input,
    cached,
    cacheWrite: 0,
    output,
    costUsd: calculateCostUsd({ input, cached, output }, modelId),
  };
}

function emptyBucket() {
  return { calls: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, costUsd: 0, costInr: 0 };
}

function addEntry(bucket, entry, inrRate) {
  const input = Number(entry.input ?? 0);
  const cached = Number(entry.cached ?? entry.cacheRead ?? 0);
  const cacheWrite = Number(entry.cacheWrite ?? 0);
  const output = Number(entry.output ?? 0);
  const costUsd = calculateCostUsd(
    { input, cached, cacheWrite, output, cost: entry.cost },
    entry.model,
  );
  bucket.calls += Number(entry.calls ?? 1);
  bucket.input += input;
  bucket.cached += cached;
  bucket.cacheWrite += cacheWrite;
  bucket.output += output;
  bucket.costUsd = roundUsd(bucket.costUsd + costUsd);
  bucket.costInr = roundInr(bucket.costUsd * inrRate);
}

function summarizeChats(chatResults, inrRate) {
  const chats = emptyBucket();
  for (const chat of chatResults) {
    if (!chat?.usage) continue;
    addEntry(chats, { ...chat.usage, calls: chat.usage.turns ?? 1, model: chat.model }, inrRate);
  }
  return chats;
}

function sumBuckets(parts, inrRate) {
  const total = emptyBucket();
  for (const part of parts) {
    total.calls += part.calls;
    total.input += part.input;
    total.cached += part.cached;
    total.cacheWrite += part.cacheWrite;
    total.output += part.output;
    total.costUsd = roundUsd(total.costUsd + part.costUsd);
  }
  total.costInr = roundInr(total.costUsd * inrRate);
  return total;
}

export function aggregateSpend({
  chatResults = [],
  toolUsageEntries = [],
  qaCalls = [],
  inrRate = INR_PER_USD,
} = {}) {
  const graftChats = summarizeChats(chatResults, inrRate);
  const graftTools = emptyBucket();
  for (const item of toolUsageEntries) {
    addEntry(graftTools, { ...item, calls: 1, model: `${item.provider}/${item.model}` }, inrRate);
  }
  const qaVision = emptyBucket();
  for (const call of qaCalls) {
    addEntry(qaVision, { ...call, calls: 1, cost: call.costUsd }, inrRate);
  }
  const total = sumBuckets([graftChats, graftTools, qaVision], inrRate);
  return { inrPerUsd: inrRate, graftChats, graftTools, qaVision, total };
}

export function formatSpendMarkdown(summary) {
  const rows = [
    ["Graft Chats", summary.graftChats],
    ["Graft Tools (site_mapper/extract)", summary.graftTools],
    ["QA Vision Audit", summary.qaVision],
    ["Total", summary.total],
  ];
  const lines = [
    "| Bucket | Calls | Input | Cached | Output | USD | INR (₹" + summary.inrPerUsd + "/$) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const [label, b] of rows) {
    lines.push(
      `| ${label} | ${b.calls} | ${b.input} | ${b.cached} | ${b.output} | $${b.costUsd.toFixed(4)} | ₹${b.costInr.toFixed(2)} |`,
    );
  }
  return lines.join("\n");
}
