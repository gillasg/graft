// What a model costs, per million tokens, so a run's spend can be shown without asking a
// provider or a person. The table covers the models Graft is used with most; a model that is not
// listed reports no price rather than a made-up one. Prices are USD per 1M tokens, as published.

export interface ModelPrice {
  /** Matched against `provider/model` and `model`, lowercase. */
  test: RegExp;
  /** What the row shows in the pricing table. */
  label: string;
  provider: string;
  model: string;
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
  /** USD per 1M cached input tokens read. */
  cacheRead: number;
  /** USD per 1M cached input tokens written. */
  cacheWrite: number;
}

export const USD_TO_INR = 96;

export const MODEL_PRICES: readonly ModelPrice[] = [
  {
    test: /gemini[- ]?4[- ]?hydrogen/,
    label: "Gemini 4 Hydrogen",
    provider: "google",
    model: "gemini-4-hydrogen",
    input: 1.25,
    output: 10,
    cacheRead: 0.125,
    cacheWrite: 0,
  },
  {
    test: /gemini[- ]?4[- ]?neon/,
    label: "Gemini 4 Neon",
    provider: "google",
    model: "gemini-4-neon",
    input: 0.3,
    output: 2.5,
    cacheRead: 0.03,
    cacheWrite: 0,
  },
  {
    test: /gemini[- ]?3\.1[- ]?pro|gemini[- ]?pro/,
    label: "Gemini 3.1 Pro",
    provider: "google",
    model: "gemini-3.1-pro",
    input: 2,
    output: 12,
    cacheRead: 0.2,
    cacheWrite: 0,
  },
  {
    test: /gemini[- ]?3\.[678][- ]?flash|gemini[- ]?flash(?![- ]?lite)/,
    label: "Gemini 3.x Flash",
    provider: "google",
    model: "gemini-3.8-flash",
    input: 0.75,
    output: 3.75,
    cacheRead: 0.075,
    cacheWrite: 0,
  },
  {
    test: /gemini[- ]?2\.5[- ]?flash(?![- ]?lite)/,
    label: "Gemini 2.5 Flash",
    provider: "google",
    model: "gemini-2.5-flash",
    input: 0.3,
    output: 2.5,
    cacheRead: 0.03,
    cacheWrite: 0,
  },
  {
    test: /gemini[- ]?flash[- ]?lite|gemini[- ]?3\.1[- ]?flash[- ]?lite/,
    label: "Gemini Flash Lite",
    provider: "google",
    model: "gemini-flash-lite",
    input: 0.25,
    output: 1.5,
    cacheRead: 0.025,
    cacheWrite: 0,
  },
  {
    test: /claude[- ]?(fable|opus)[- ]?5\.1|claude[- ]?opus[- ]?5/,
    label: "Claude Opus 5",
    provider: "anthropic",
    model: "claude-opus-5",
    input: 5.5,
    output: 27.5,
    cacheRead: 0.55,
    cacheWrite: 6.875,
  },
  {
    test: /claude[- ]?fable[- ]?5(?!\.1)|claude[- ]?opus[- ]?4/,
    label: "Claude Fable 5",
    provider: "anthropic",
    model: "claude-fable-5",
    input: 10,
    output: 50,
    cacheRead: 1,
    cacheWrite: 12.5,
  },
  {
    test: /claude[- ]?(sonnet|haiku)/,
    label: "Claude Sonnet / Haiku",
    provider: "anthropic",
    model: "claude-sonnet",
    input: 3,
    output: 15,
    cacheRead: 0.3,
    cacheWrite: 3.75,
  },
  {
    test: /deepseek[- ]?v4\.1[- ]?flash/,
    label: "DeepSeek V4.1 Flash",
    provider: "deepseek",
    model: "deepseek-v4.1-flash",
    input: 0.3,
    output: 1.2,
    cacheRead: 0.006,
    cacheWrite: 0,
  },
  {
    test: /deepseek[- ]?v4[- ]?pro/,
    label: "DeepSeek V4 Pro",
    provider: "deepseek",
    model: "deepseek-v4-pro",
    input: 1.32,
    output: 3.96,
    cacheRead: 0.044,
    cacheWrite: 0,
  },
  {
    test: /gpt[- ]?6[- ]?luna/,
    label: "GPT-6 Luna",
    provider: "openai",
    model: "gpt-6-luna",
    input: 0.11,
    output: 0.55,
    cacheRead: 0.011,
    cacheWrite: 0.1375,
  },
  {
    test: /gpt[- ]?5\.6[- ]?sol/,
    label: "GPT-5.6 Sol",
    provider: "openai",
    model: "gpt-5.6-sol",
    input: 4,
    output: 20,
    cacheRead: 0.4,
    cacheWrite: 5,
  },
  {
    test: /gpt[- ]?5\.5(?![- ]?pro)/,
    label: "GPT-5.5",
    provider: "openai",
    model: "gpt-5.5",
    input: 5,
    output: 30,
    cacheRead: 0.5,
    cacheWrite: 0,
  },
  {
    test: /gpt[- ]?5(?!\.)/,
    label: "GPT-5",
    provider: "openai",
    model: "gpt-5",
    input: 1.25,
    output: 10,
    cacheRead: 0.125,
    cacheWrite: 0,
  },
];

/** The price row for a model, if the table knows it. */
export function priceFor(
  provider: string | undefined,
  model: string | undefined,
): ModelPrice | undefined {
  const full = `${provider ?? ""}/${model ?? ""}`.toLowerCase();
  const bare = (model ?? "").toLowerCase();
  return MODEL_PRICES.find((row) => row.test.test(full) || row.test.test(bare));
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Spend {
  usd: number;
  inr: number;
  /** False when the model is not in the table, so the caller shows tokens instead of a price. */
  priced: boolean;
  /** The row that priced it, when known. */
  price?: ModelPrice;
}

/** What one turn's tokens cost, in dollars and rupees. */
export function spendFor(
  provider: string | undefined,
  model: string | undefined,
  usage: TokenUsage,
): Spend {
  const price = priceFor(provider, model);
  if (!price) return { usd: 0, inr: 0, priced: false };
  const usd =
    (usage.input * price.input +
      usage.output * price.output +
      usage.cacheRead * price.cacheRead +
      usage.cacheWrite * price.cacheWrite) /
    1_000_000;
  return { usd, inr: usd * USD_TO_INR, priced: true, price };
}

/** `$0.02`, `$1.20`: a session total, tiny amounts included. */
export function formatUsd(value: number): string {
  if (value <= 0) return "$0.00";
  if (value < 0.01) return "<$0.01";
  return "$" + value.toFixed(2);
}

/** `₹2`, `₹14`, `₹0.40`: rupees, rounded the way a person reads a bill. */
export function formatInr(value: number): string {
  if (value <= 0) return "₹0";
  if (value < 0.1) return "<₹0.10";
  if (value < 100) return "₹" + (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
  return "₹" + Math.round(value).toLocaleString("en-IN");
}

/** The one line the side panel shows: `₹1.6 · $0.02`. */
export function formatSpend(spend: Spend): string {
  return `${formatInr(spend.inr)} · ${formatUsd(spend.usd)}`;
}
