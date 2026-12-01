// Operations an agent should never be offered as an ordinary call: the site's own sign-in and
// token plumbing (`realtimeToken`, `/oauth/token`) and changes to the account itself (username,
// password, email, sign-up). They stay in the model so other calls can depend on them, but they
// are not listed as reads, and a call names them as account changes.

import type { Operation } from "./types.js";

const ACCOUNT_WORDS =
  /\b(?:update|change|set|edit|reset|generate[d]?)[\s_-]*(?:user[\s_-]*name|usernames?|password|email|phone|handle)s?\b|\b(?:sign[\s_-]*up|register|registration|onboarding|delete[\s_-]*account|deactivate)\b/i;
const TOKEN_WORDS =
  /\b(?:realtime|session|access|refresh|auth|csrf|xsrf|id|captcha)[\s_-]*tokens?\b|\/token\b/i;
// The page reporting on itself (its errors, its events, experiment exposure): never a call to offer.
const SELF_REPORT =
  /\/(?:client[-_]?errors?|error[-_]?logs?|events|expose[-_]?variant)(?:\/|\s|$)|\bexpose[\s_-]*variant\b/i;

function spaced(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

/** True for sign-in/token plumbing or a change to the account itself. */
export function isAccountOperation(operation: HygieneOperation): boolean {
  if (operation.role === "auth") return true;
  // A GraphQL endpoint shares one path; its operation name says what the call is.
  const named = operation.match?.field?.value ?? operation.match?.graphql?.operationName;
  const text = `${spaced(operation.id)} ${operation.path} ${named ? spaced(named) : ""}`;
  return TOKEN_WORDS.test(text) || ACCOUNT_WORDS.test(text) || SELF_REPORT.test(text);
}

type HygieneOperation = Pick<Operation, "id" | "path" | "role"> & {
  match?: { field?: { value?: string }; graphql?: { operationName?: string } } | undefined;
};

/** The operations to offer an agent: everything except account and token plumbing. */
export function offeredOperations<T extends HygieneOperation>(operations: readonly T[]): T[] {
  return operations.filter((operation) => !isAccountOperation(operation));
}

// A segment after one of these names a person, not a resource: /user/<handle>/public_profile.
const PERSON_SEGMENT =
  /^(?:u|user|users|profile|profiles|people|person|member|members|account|accounts|author|authors)$/i;

/**
 * Path literals with a signed-in person's handle replaced by "user", so a handle never becomes
 * part of an operation name (getGraftaeonPublicProfile → getUserPublicProfile).
 */
export function withoutHandles(segments: readonly string[]): string[] {
  return segments.map((part, index) => {
    if (part.startsWith("@") && part.length > 1) return "user";
    const before = segments[index - 1];
    if (!before || !PERSON_SEGMENT.test(before) || part.startsWith("{")) return part;
    return PERSON_SEGMENT.test(part) ? part : "user";
  });
}
