// The cell API for write fencing (write-fence.ts): enteringCommit(name) right before the click
// that sends a change, notCommitted(name, {siteRefused}) only on proof nothing was created, and
// fencedCommits() to list the settled marks, readBackDone() once
// the change is read back, and ensureSignedIn(check) for a mid-run second sign-in, refused between a
// commit and its read-back (second-sign-in.ts). The journal lives as long as the chat's realm.
import { createWriteFence } from "./write-fence.js";

export const browserWriteFenceApi = `
var __writeFence = (${createWriteFence.toString()})();
function enteringCommit(name, options) { return __writeFence.enteringCommit(name, options); }
function notCommitted(name, options) { return __writeFence.notCommitted(name, options || {}); }
function fencedCommits() { return __writeFence.fencedCommits(); }
function readBackDone() { __writeFence.verified(); }
async function ensureSignedIn(check) {
  __writeFence.beforeSignIn();
  var kept;
  try { kept = await check(); } catch (error) {
    var failed = new Error("SessionNotKept: the session was not kept: " + (error && error.message ? error.message : String(error)));
    failed.name = "SessionNotKept"; throw failed;
  }
  if (!kept) { var lost = new Error("SessionNotKept: the session was not kept after the second sign-in"); lost.name = "SessionNotKept"; throw lost; }
}
`;
