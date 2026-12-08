// `Type / for Teach, Watch, Fill` shows on the first few summons, then never again. The count
// lives in the extension, not the page, so each browser person sees it once.

export const HINT_KEY = "graftOrbHintShown";
export const HINT_SUMMONS = 3;

/** True while the hint should show; counts this summon. */
export async function takeHint(): Promise<boolean> {
  const stored = (await chrome.storage.local.get(HINT_KEY).catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const shown = Number(stored[HINT_KEY]) || 0;
  const show = shown < HINT_SUMMONS;
  if (show) await chrome.storage.local.set({ [HINT_KEY]: shown + 1 }).catch(() => undefined);
  return show;
}

/** The user understood it: never show the hint again. */
export async function retireHint(): Promise<void> {
  await chrome.storage.local.set({ [HINT_KEY]: HINT_SUMMONS }).catch(() => undefined);
}
