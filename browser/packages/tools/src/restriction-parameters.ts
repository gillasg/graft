// The tool-schema fields for #1/#2/#3: one `restrictions` object lifted per call or for the site.
// Kept apart so definitions.ts stays inside the source line limit and the tool text stays small.

export const siteRestrictionParameters = {
  restrictions: {
    type: "object",
    description:
      "Lift a restriction: {unpauseApi?, volumeCap?: 'off'|'reset'|{readsPerMinute,writesPerSecond,lanes}, pace?: 'reset'|{perSecond,burst}, clear429?}. Per call it lasts that call; with action restrictions it is saved for the site.",
  },
  persist: {
    type: "boolean",
    description: "For restrictions: save the override beside the site (default true).",
  },
} as const;
