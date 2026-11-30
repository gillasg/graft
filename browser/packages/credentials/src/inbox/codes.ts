import { decodeEntities } from "./shield.js";

// What the OTP & verification permission may take out of a message, and nothing more: a one-time
// code or a verification link, only from a sender on the very site being signed into. Codes that
// approve money (a payment, a transfer, a card) are never used.

const CODE_WORDS =
  /\b(code|otp|passcode|one.?time|verification|verify|security|login|sign.?in|pin)\b/i;
const MONEY_WORDS =
  /\b(payment|pay|paid|transaction|transfer|debit(ed)?|credit(ed)?|card ending|purchase|amount|upi|rs\.?|inr|usd)\b|[₹$€£]/i;
const LINK_WORDS = /verif|confirm|activat|magic|validate|sign.?in|signin|login|auth|token|email/i;

/** The registrable part of a host, near enough: example.com, example.co.uk. */
export function baseDomain(host: string): string {
  const parts = host
    .toLowerCase()
    .replace(/^www\./, "")
    .split(".");
  if (parts.length <= 2) return parts.join(".");
  const second = parts.at(-2) ?? "";
  const keep = second.length <= 3 && (parts.at(-1) ?? "").length === 2 ? 3 : 2;
  return parts.slice(-keep).join(".");
}

/** The sender's domain belongs to the site being signed into (github.com ← noreply@github.com). */
export function senderMatches(address: string, host: string): boolean {
  const domain = address.split("@")[1]?.toLowerCase().replace(/>$/, "");
  if (!domain) return false;
  const base = baseDomain(host);
  return domain === base || domain.endsWith("." + base);
}

/** The code in a message, when it reads like a sign-in code and not a payment approval. */
export function extractCode(text: string): string | undefined {
  if (!CODE_WORDS.test(text) || MONEY_WORDS.test(text)) return undefined;
  const near = text.match(
    /(?:code|otp|passcode|pin)[^A-Za-z0-9]{0,30}(?:is[^A-Za-z0-9]{0,5})?([A-Z]{0,3}-?\d{4,8})\b/i,
  );
  if (near?.[1]) return near[1].replace(/^[A-Z]{1,3}-/i, "");
  const mixed = mixedCode(text);
  if (mixed) return mixed;
  const before = text.match(/\b(\d{4,8})\b[^.]{0,40}(?:is your|is the|as your)/i);
  if (before?.[1]) return before[1];
  // Never a colour (#333333) or part of a longer token.
  const six = [...text.matchAll(/(?<![#\w-])\d{6}\b/g)].map((match) => match[0]);
  return six.find((value) => !/^(19|20)\d\d$/.test(value));
}

// Letters and digits mixed (Booking.com mails "3K7XQ2"): upper case only, at least one digit,
// right after a code word or alone on its line, so ordinary words are never taken for one.
const MIXED = /^[A-Z0-9]{4,8}$/;
const isMixed = (token: string) => MIXED.test(token) && /\d/.test(token) && /[A-Z]/.test(token);

function mixedCode(text: string): string | undefined {
  for (const match of text.matchAll(
    /(?:code|otp|passcode|pin)\b[^A-Za-z0-9]{0,30}(?:is\b[^A-Za-z0-9]{0,5})?([A-Za-z0-9]{4,8})\b/gi,
  ))
    if (match[1] && isMixed(match[1])) return match[1];
  return text
    .split("\n")
    .map((line) => line.trim())
    .find(isMixed);
}

/** The first https link on the site's own domain that reads like a verification or sign-in link. */
export function extractVerifyLink(text: string, html: string, host: string): string | undefined {
  const base = baseDomain(host);
  const found = [
    ...[...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((match) =>
      decodeEntities(match[1] ?? ""),
    ),
    ...[...text.matchAll(/https:\/\/[^\s<>"')\]]+/g)].map((match) => match[0]),
  ];
  for (const candidate of found) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    const site = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !(site === base || site.endsWith("." + base))) continue;
    if (LINK_WORDS.test(url.pathname + url.search)) return url.toString();
  }
  return undefined;
}
