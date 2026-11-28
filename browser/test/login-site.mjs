// A two-step sign-in (email, then password, then a one-time code) and Agent Accounts
// holding its login and TOTP secret, for the sign-in test.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { totpCode } from "../packages/credentials/dist/index.js";
import { fakeAgentVault } from "./fake-agent-vault.mjs";

export const LOGIN = {
  username: "me@example.com",
  password: "hunter2-Secret!",
  totp: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
};

/** The codes the site accepts now: this 30-second step and the one either side. */
function codeOk(code) {
  const now = Date.now();
  return [-30_000, 0, 30_000].some((skew) => totpCode(LOGIN.totp, now + skew) === code);
}

const page = (title, body) =>
  `<!doctype html><title>${title}</title><main><h1>${title}</h1>${body}</main>`;

export function loginRoutes(request, response) {
  const url = new URL(request.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/login") && url.pathname !== "/account") return false;
  response.setHeader("content-type", "text/html");
  if (url.pathname === "/login")
    response.end(
      page(
        "Sign in",
        `<form action="/login/password"><label>Email <input name="email" type="email" autocomplete="username"></label><button type="submit">Next</button></form>`,
      ),
    );
  else if (url.pathname === "/login/password") {
    const error = url.searchParams.get("error") ? "<p>Wrong password</p>" : "";
    response.end(
      page(
        "Password",
        `${error}<form action="/login/check"><input type="hidden" name="email" value="${url.searchParams.get("email") ?? ""}"><label>Password <input name="password" type="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form>`,
      ),
    );
  } else if (url.pathname === "/login/check") {
    const ok =
      url.searchParams.get("email") === LOGIN.username &&
      url.searchParams.get("password") === LOGIN.password;
    response.statusCode = 302;
    response.setHeader("location", ok ? "/login/code" : "/login/password?error=1");
    response.end();
  } else if (url.pathname === "/login/code")
    response.end(
      page(
        "Verify",
        `<form action="/login/verify"><label>Code <input name="otp" inputmode="numeric" autocomplete="one-time-code"></label><button type="submit">Verify</button></form>`,
      ),
    );
  else if (url.pathname === "/login/verify") {
    response.statusCode = 302;
    response.setHeader(
      "location",
      codeOk(url.searchParams.get("otp")) ? "/account" : "/login/code",
    );
    response.end();
  } else response.end(page("Account", `<p>Signed in as ${LOGIN.username}</p>`));
  return true;
}

/** Agent Accounts holding this site's login and its two-factor secret. */
export async function fakeLoginVault(home, host) {
  const vault = await fakeAgentVault(home);
  await vault.reset([{ username: LOGIN.username, password: LOGIN.password, host }]);
  const state = await vault.read();
  state.items[`graft-agent-vault-totp|default|${host}|${LOGIN.username}`] = LOGIN.totp;
  await writeFile(vault.dir + "/state.json", JSON.stringify(state));
  const index = JSON.parse(await readFile(join(home, "agent-vault.json"), "utf8"));
  index.entries[0].hasTotp = true;
  await writeFile(join(home, "agent-vault.json"), JSON.stringify(index));
  return vault;
}
