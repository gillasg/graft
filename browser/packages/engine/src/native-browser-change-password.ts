import {
  DEEP,
  MARK,
  evaluateForm,
  markSubmit,
  submitReacted,
} from "./native-browser-signin-find.js";
import { clickSubmit, typeInto } from "./native-browser-signin-page.js";
import { rememberSecrets } from "./native-browser-secrets.js";
import { markVaultFill } from "./native-browser-password-lock.js";

// bu.changePassword(): rotates the Agent Accounts password of the site the tab is on.
// 1. The site's change page comes from `/.well-known/change-password` (same host only).
// 2. The machine reads the old password and keeps a new one as *pending* (rotation-begin).
// 3. Old and new are typed into the change form here, never through agent code, and it is sent.
// 4. The page's answer decides: confirmed saves the new password, anything else rolls back and the
//    old one stays saved (rotation-finish). The agent sees only the outcome.

type Ask = (request: unknown) => Promise<unknown>;

export interface ChangePasswordDeps {
  ask: Ask;
  tabUrl: (tabId: number) => Promise<string>;
  navigate: (tabId: number, url: string) => Promise<void>;
  run: (tabId: number, expression: string) => Promise<unknown>;
  type: (tabId: number, field: string, value: string) => Promise<boolean>;
  submit: (tabId: number) => Promise<boolean>;
  /** Whether the page took the change, read after the submit. */
  outcome: (tabId: number) => Promise<"accepted" | "refused" | "unclear">;
}

export type ChangePasswordReason =
  | "NO_CHANGE_PAGE"
  | "NO_PASSWORD_FIELD"
  | "NO_SAVED_LOGIN"
  | "CHOOSE_ACCOUNT"
  | "ROTATION_BUSY"
  | "REFUSED"
  | "UNCLEAR";

export interface ChangePasswordResult {
  changed: boolean;
  site: string;
  state?: string;
  reason?: ChangePasswordReason;
}

/** Marks the change form: the current-password field and the new (and confirm) fields. */
export const MARK_CHANGE = `(() => {
  ${DEEP}
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && !el.disabled && !el.readOnly; };
  const fields = all("input[type=password]").filter(shown).slice(0, 4);
  const auto = (el) => (el.getAttribute("autocomplete") || "").toLowerCase();
  let current = fields.find((el) => auto(el) === "current-password");
  if (!current && fields.length >= 2 && !fields.some((el) => auto(el) === "new-password")) current = fields[0];
  if (!current && fields.length >= 3) current = fields[0];
  const fresh = fields.filter((el) => el !== current);
  if (!current || !fresh.length) return { current: false, fresh: 0, rules: "" };
  current.setAttribute(${JSON.stringify(MARK)}, "oldpw");
  fresh.forEach((el, index) => el.setAttribute(${JSON.stringify(MARK)}, "newpw" + index));
  return { current: true, fresh: fresh.length, rules: fresh[0].getAttribute("passwordrules") || "" };
})()`;

interface Marked {
  current: boolean;
  fresh: number;
  rules: string;
}

export async function changePasswordOnPage(
  tabId: number,
  options: { account?: unknown },
  deps: ChangePasswordDeps,
): Promise<ChangePasswordResult> {
  const pageUrl = await deps.tabUrl(tabId);
  const site = siteOf(pageUrl);
  if (!site) throw new Error("INVALID_TARGET: a password change needs an http(s) page");
  const found = (await deps
    .ask({ credential: "change-password-url", url: pageUrl })
    .catch(() => undefined)) as { url?: string | null } | undefined;
  if (!found?.url) return { changed: false, site, reason: "NO_CHANGE_PAGE" };
  await deps.navigate(tabId, found.url);
  const marked = (await deps.run(tabId, MARK_CHANGE).catch(() => undefined)) as Marked | undefined;
  if (!marked?.current || !marked.fresh)
    return { changed: false, site, reason: "NO_PASSWORD_FIELD" };
  const begun = (await deps.ask({
    credential: "rotation-begin",
    url: pageUrl,
    changeUrl: found.url,
    ...(typeof options.account === "string" ? { account: options.account } : {}),
    ...(marked.rules ? { passwordRules: marked.rules } : {}),
  })) as {
    started?: boolean;
    error?: ChangePasswordReason;
    oldPassword?: string;
    newPassword?: string;
  };
  if (!begun.started || !begun.oldPassword || !begun.newPassword)
    return { changed: false, site, reason: begun.error ?? "NO_SAVED_LOGIN" };
  return sendChange(tabId, { pageUrl, site, fresh: marked.fresh }, begun as Pair, deps);
}

interface Pair {
  oldPassword: string;
  newPassword: string;
}

async function sendChange(
  tabId: number,
  page: { pageUrl: string; site: string; fresh: number },
  pair: Pair,
  deps: ChangePasswordDeps,
): Promise<ChangePasswordResult> {
  rememberSecrets([pair.oldPassword, pair.newPassword]);
  let typed = await deps.type(tabId, "oldpw", pair.oldPassword);
  for (let index = 0; index < page.fresh; index++)
    typed = (await deps.type(tabId, "newpw" + index, pair.newPassword)) && typed;
  const outcome = typed && (await deps.submit(tabId)) ? await deps.outcome(tabId) : "refused";
  const ok = outcome === "accepted";
  const finished = (await deps
    .ask({ credential: "rotation-finish", url: page.pageUrl, ok })
    .catch(() => undefined)) as { state?: string } | undefined;
  const state = finished?.state ?? (ok ? "confirmed" : "rolled-back");
  if (ok && state === "confirmed") return { changed: true, site: page.site, state };
  return {
    changed: false,
    site: page.site,
    state,
    reason: outcome === "unclear" ? "UNCLEAR" : "REFUSED",
  };
}

/** The real browser: the tab, its form and the submit, as the sign-in helpers use them. */
export function browserChangeDeps(ask: Ask): ChangePasswordDeps {
  let before: Awaited<ReturnType<typeof markSubmit>>;
  return {
    ask,
    tabUrl: async (tabId) => (await chrome.tabs.get(tabId)).url ?? "",
    navigate: async (tabId, url) => {
      await chrome.tabs.update(tabId, { url });
      await loaded(tabId);
    },
    run: evaluateForm,
    type: (tabId, field, value) => {
      markVaultFill(tabId);
      return typeInto(tabId, field, value);
    },
    submit: async (tabId) => {
      before = await markSubmit(tabId);
      return clickSubmit(tabId);
    },
    outcome: async (tabId) => {
      await new Promise((done) => setTimeout(done, 2500));
      return readOutcome(tabId, before);
    },
  };
}

const OUTCOME = `(() => {
  ${DEEP}
  const text = String(document.body?.innerText || "").slice(0, 20000);
  const left = all("input[type=password]").filter((el) => el.value).length;
  return { left, ok: /password (has been |was |is )?(changed|updated|reset)|changes? saved|successfully/i.test(text),
    bad: /(incorrect|wrong|invalid|does ?n.?t match|too (short|weak|common)|not (strong|allowed)|must (contain|be|include))/i.test(text) };
})()`;

async function readOutcome(
  tabId: number,
  before: Awaited<ReturnType<typeof markSubmit>>,
): Promise<"accepted" | "refused" | "unclear"> {
  const read = (await evaluateForm(tabId, OUTCOME).catch(() => undefined)) as
    { left: number; ok: boolean; bad: boolean } | undefined;
  if (read?.bad) return "refused";
  if (read?.ok) return "accepted";
  const reacted = before ? await submitReacted(tabId, before) : false;
  return reacted && read?.left === 0 ? "accepted" : "unclear";
}

async function loaded(tabId: number, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await new Promise((done) => setTimeout(done, 300));
  while (Date.now() < deadline) {
    if ((await chrome.tabs.get(tabId)).status === "complete") return;
    await new Promise((done) => setTimeout(done, 250));
  }
}

function siteOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.hostname : "";
  } catch {
    return "";
  }
}
