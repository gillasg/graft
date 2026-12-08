// help() packs that load by themselves: each pack may declare autoInject.keywords (words in the
// user's request) and autoInject.url (sites the user is on or names). A match puts that pack's
// text in the first turn, so the guidance arrives when it matters and the always-on prompt stays
// the same size. At most AUTO_INJECT_CAP packs load per turn, site matches first.

import { HELP_TOPICS } from "./code-api-help.js";

export interface AutoInject {
  keywords?: string[];
  url?: string[];
}

export const AUTO_INJECT_CAP = 2;
/** A pack past this many characters stays behind help(topic): it would cost more than it saves. */
export const AUTO_INJECT_MAX_CHARS = 2200;

export const HELP_AUTO_INJECT: Record<string, AutoInject> = {
  x: { url: ["x.com", "twitter.com"], keywords: ["tweet", "tweets", "replies"] },
  "ai-sites": {
    url: ["chatgpt.com", "gemini.google.com", "grok.com", "perplexity.ai", "kimi.com"],
    keywords: ["chatgpt", "gemini", "grok", "perplexity"],
  },
  commerce: {
    url: ["amazon.com", "amazon.in", "flipkart.com", "ebay.com", "walmart.com"],
    keywords: ["price", "prices", "cheapest", "in stock", "buy", "delivery", "pincode", "cart"],
  },
  gated: { keywords: ["captcha", "bot check", "cloudflare", "verify you are human"] },
  forms: { keywords: ["fill the form", "fill in the form", "fill out", "sign up form"] },
  export: { keywords: ["export", "csv", "spreadsheet", "every row", "whole list"] },
  snipe: { keywords: ["exactly at", "the moment it opens", "drop at", "tickets go on sale"] },
};

export interface InjectedPack {
  topic: string;
  reason: "url" | "keyword";
  text: string;
}

/** The packs a request and the pages it is about call for, site matches first. */
export function autoInjectPacks(prompt: string, urls: string[]): InjectedPack[] {
  const hosts = urls.map(hostOf).filter(Boolean);
  const words = ` ${prompt.toLowerCase().replace(/[^a-z0-9.\-\s]+/g, " ")} `;
  const picked: InjectedPack[] = [];
  const add = (topic: string, reason: InjectedPack["reason"]) => {
    const text = HELP_TOPICS[topic];
    if (
      !text ||
      text.length > AUTO_INJECT_MAX_CHARS ||
      picked.length >= AUTO_INJECT_CAP ||
      picked.some((p) => p.topic === topic)
    )
      return;
    picked.push({ topic, reason, text });
  };
  for (const [topic, rule] of Object.entries(HELP_AUTO_INJECT))
    if (rule.url?.some((site) => hosts.some((host) => onSite(host, site)) || words.includes(site)))
      add(topic, "url");
  for (const [topic, rule] of Object.entries(HELP_AUTO_INJECT))
    if (rule.keywords?.some((keyword) => words.includes(` ${keyword} `))) add(topic, "keyword");
  return picked;
}

function onSite(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}
