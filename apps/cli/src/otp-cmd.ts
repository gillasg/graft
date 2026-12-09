import { flag, has, type Args } from "browserkit/dist/args.js";
import type { Command } from "browserkit/dist/usage.js";
import type { DaemonHost } from "./host.js";

// graft otp: Fast OTP. A one-time code or a magic link the site just sent is read from the user's
// own signed-in webmail tab (Gmail, Outlook, Proton) or Google Messages for web, and goes straight
// into the page. Nothing is connected or stored (no IMAP, no OAuth, no mailbox password), and the
// code or link is never printed: the answer says only whether it worked and where it came from.

const SECONDS = 90;

/** The browser_code cell for one action on one tab: only the outcome comes back. */
export function otpCell(action: "fill" | "link", tabId: number, waitMs: number): string {
  const call = action === "fill" ? "fillCode" : "openVerifyLink";
  return `(async () => {
  await bu.use(${JSON.stringify(tabId)});
  return await bu.${call}({ waitMs: ${JSON.stringify(waitMs)} });
})()`;
}

const ACTIVE_TAB = `(async () => (await browser.activeTab())?.id ?? null)()`;

type OtpAction = "fill" | "link";
type OtpResult = { filled?: boolean; opened?: boolean; from?: string; reason?: string } | undefined;

function actionOf(args: Args): OtpAction {
  const action = args.positional[0];
  if (action !== "fill" && action !== "link")
    throw new Error("Usage: graft otp fill|link [--tab <id>] [--wait <seconds>] [--json]");
  return action;
}

async function tabFor(host: DaemonHost, args: Args): Promise<number> {
  const given = flag(args, "tab");
  const tabId = given
    ? Number(given)
    : Number(await host.runInBrowser(ACTIVE_TAB, { session: "otp" }));
  if (!Number.isInteger(tabId) || tabId <= 0)
    throw new Error("No tab to use: open the site's code or sign-up page, or pass --tab <id>.");
  return tabId;
}

function waitSeconds(args: Args): number {
  const value = Number(flag(args, "wait") ?? SECONDS) || SECONDS;
  return Math.min(Math.max(value, 5), 300);
}

/** Whether the action did its job, then the one line the user (or the model) reads. */
function outcome(action: OtpAction, result: OtpResult): { ok: boolean; line: string } {
  if (action === "fill")
    return result?.filled === true
      ? {
          ok: true,
          line: `Filled the code from ${result.from ?? "your webmail"} and submitted it.`,
        }
      : { ok: false, line: `Nothing arrived (${result?.reason ?? "no answer"}).` };
  return result?.opened === true
    ? { ok: true, line: "Opened the verification link in the tab." }
    : { ok: false, line: `No link to open (${result?.reason ?? "no answer"}).` };
}

async function otp(host: DaemonHost, args: Args): Promise<number> {
  const action = actionOf(args);
  const tabId = await tabFor(host, args);
  const seconds = waitSeconds(args);
  const result = (await host.runInBrowser(otpCell(action, tabId, seconds * 1000), {
    session: "otp",
    timeoutMs: (seconds + 30) * 1000,
  })) as OtpResult;
  const { ok, line } = outcome(action, result);
  if (has(args, "json")) process.stdout.write(JSON.stringify(result ?? {}) + "\n");
  else if (ok) process.stdout.write(`${line}\n`);
  else process.stdout.write(`${line} Keep your webmail signed in in Chrome, then try again.\n`);
  return ok ? 0 : 1;
}

export function otpCommand(host: DaemonHost): Command {
  return {
    name: "otp",
    group: "Graft",
    summary: "Fast OTP: fill a sign-in code or open a magic link from your signed-in webmail",
    help: `Usage: graft otp fill [--tab <id>] [--wait <seconds>] [--json]
       graft otp link [--tab <id>] [--wait <seconds>] [--json]

fill waits for the one-time code the site just sent, reads it from your own signed-in webmail tab
in Chrome (Gmail, Outlook or Proton) or Google Messages for web, types it into the page's code
field and submits it. link opens the verification link the site just mailed, from the site's own
domain, in the tab. The tab is the active one unless --tab names it; --wait defaults to 90 s.

Graft connects no mailbox and stores nothing: no IMAP, no OAuth, no passwords. Only mail from the
site in the tab is read, payment and transfer codes are skipped, and the code or link is never
printed: you see whether it worked and where it came from.`,
    run: (args) => otp(host, args),
  };
}
