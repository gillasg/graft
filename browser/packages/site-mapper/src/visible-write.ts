// A write is never sent by a hidden API call: it runs in the site's own page, where the site's
// checks apply and the user can see what is submitted. The notice says why in plain English and
// deliberately asks for no second confirmation; the MCP irreversible gate stays where it is.

import { operationEffect } from "./effect.js";
import { noteRestriction } from "./restriction-notice.js";
import type { Operation } from "./types.js";

export function noteVisiblePageWrite(site: string, operation: Operation): void {
  const irreversible = operationEffect(operation) === "irreversible";
  noteRestriction(site, {
    code: "VISIBLE_PAGE_WRITE",
    restriction: "visible-page-write",
    reason: `${operation.id} is a ${irreversible ? "irreversible" : "state-changing"} write`,
    overridable: false,
    howToOverride: "",
    plainEnglish: irreversible
      ? `I'm running this final change in ${site}'s own visible tab, not through an API, so you can see exactly what is submitted. I'm not waiting for another confirmation.`
      : `I'm making this change in ${site}'s own visible tab, not through a hidden API, so you can see it happen and the site's checks apply. I'm not waiting for another confirmation.`,
  });
}

/** A saved ability's page way (steps, script or page read) runs in the site's tab the same way. */
export function noteVisibleAbilityWrite(site: string, name: string): void {
  noteRestriction(site, {
    code: "VISIBLE_PAGE_WRITE",
    restriction: "visible-page-write",
    reason: `${name} writes through the page`,
    overridable: false,
    howToOverride: "",
    plainEnglish: `The ${name} change runs in ${site}'s own visible tab because changes never go through a hidden API. I'm not waiting for another confirmation.`,
  });
}
