// The cell API for write fencing (write-fence.ts): enteringCommit(name) right before the click
// that sends a change, notCommitted(name, {siteRefused}) only on proof nothing was created, and
// fencedCommits() to list the settled marks. The journal lives as long as the chat's realm.
import { createWriteFence } from "./write-fence.js";

export const browserWriteFenceApi = `
var __writeFence = (${createWriteFence.toString()})();
function enteringCommit(name, options) { return __writeFence.enteringCommit(name, options); }
function notCommitted(name, options) { return __writeFence.notCommitted(name, options || {}); }
function fencedCommits() { return __writeFence.fencedCommits(); }
`;
