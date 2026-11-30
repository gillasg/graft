// Sign-in pages built the ways real sites build them: the form in an open shadow root, in a
// same-origin iframe, in a frame of another origin on the same site, in a frame of another site,
// and a form whose button does nothing. Agent Accounts holds the login. Every submitted login is
// recorded, so a test can prove nothing reached a site it must not reach.
import { fakeAgentVault } from "./fake-agent-vault.mjs";

export const SIGNIN = { username: "me@example.com", password: "shadow-Secret-42!" };

const html = (title, body) => `<!doctype html><title>${title}</title><body>${body}</body>`;
const fields = `<label>Email <input name="email" type="email" autocomplete="username"></label>
<label>Password <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button>`;
const form = `<form action="/signin/check" method="get">${fields}</form>`;

// A visible one-touch check: a click on it issues the token (or, "stuck", does nothing), and the
// form only goes through with a token. Clicks are counted on the server so a test can prove
// bu.signIn() clicked exactly once, and never on a puzzle.
export const checkClicks = { count: 0 };
const widget = (clears) =>
  `<div class="cf-turnstile" style="width:300px;height:65px;border:1px solid #888" onclick="fetch('/signin/clicked');${clears ? "document.querySelector('[name=cf-turnstile-response]').value='ok'" : ""}"><input type="hidden" name="cf-turnstile-response"></div>`;
const guarded = `<form action="/signin/check" method="get" onsubmit="if (!document.querySelector('[name=cf-turnstile-response]').value) event.preventDefault()">${fields}</form>`;

export function signinRoutes(seen) {
  return (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    if (!url.pathname.startsWith("/signin")) return false;
    response.setHeader("content-type", "text/html");
    const port = url.port;
    const pages = {
      "/signin/shadow": html(
        "Sign in",
        `<login-box></login-box><script>customElements.define("login-box", class extends HTMLElement {
          constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(form)}; }
        });</script>`,
      ),
      "/signin/frame-form": html("Frame", form),
      "/signin/iframe": html(
        "Sign in",
        `<iframe src="/signin/frame-form" width="500" height="300"></iframe>`,
      ),
      "/signin/auth-frame": html(
        "Sign in",
        `<iframe src="http://auth.app.localhost:${port}/signin/frame-form" width="500" height="300"></iframe>`,
      ),
      "/signin/other-site-frame": html(
        "Sign in",
        `<iframe src="http://localhost:${port}/signin/frame-form" width="500" height="300"></iframe>`,
      ),
      "/signin/dead": html("Sign in", `<form onsubmit="event.preventDefault()">${fields}</form>`),
      "/signin/captcha": html(
        "Sign in",
        `<form onsubmit="event.preventDefault()">${fields}</form><div class="cf-turnstile"><input type="hidden" name="cf-turnstile-response"></div>`,
      ),
      "/signin/turnstile": html("Sign in", guarded + widget(true)),
      "/signin/turnstile-stuck": html("Sign in", guarded + widget(false)),
      "/signin/puzzle": html(
        "Sign in",
        guarded +
          widget(true) +
          `<iframe src="/signin/plain?k=recaptcha-bframe" width="400" height="400"></iframe>`,
      ),
      // AniList: a Vue form whose "Login" is a <div class="submit">, beside a Turnstile that
      // already passed by itself (its answer is filled in, and no frame is in the page's DOM).
      "/signin/div-submit": html(
        "Sign in",
        `<form onsubmit="event.preventDefault()"><input placeholder="Email" type="text">
        <input placeholder="Password" type="password">
        <div class="submit" style="cursor:pointer;padding:8px" onclick="const f = this.closest('form'); location.href = '/signin/check?email=' + encodeURIComponent(f.querySelector('[placeholder=Email]').value) + '&password=' + encodeURIComponent(f.querySelector('[type=password]').value)">Login</div>
        <input type="hidden" name="cf-turnstile-response" value="passed-token"></form>`,
      ),
      // Chess.com: a wrong password reloads the login page, which draws its form and "This password
      // is incorrect." only after its script runs. Read at once, the page shows no password field.
      "/signin/refuses": html(
        "Log in",
        `<form action="/signin/refuse" method="get">${fields}</form>`,
      ),
      "/signin/refused": html(
        "Log in",
        `<div id="app"></div><script>setTimeout(() => { document.getElementById("app").innerHTML = ${JSON.stringify(
          `<p role="alert">This password is incorrect. Forgot / Reset password?</p>${form}`,
        )}; }, 1200);</script>`,
      ),
      // MakeMyTrip-style passwordless sign-in: an email, then a code mailed to it. No password.
      "/signin/otp": html(
        "Log in",
        `<form action="/signin/otp-code" method="get"><label>Email <input name="email" type="email" autocomplete="username"></label><button type="submit">Continue</button></form>`,
      ),
      "/signin/otp-code": html(
        "Enter code",
        `<form action="/signin/account" method="get"><label>Code <input name="code" autocomplete="one-time-code" inputmode="numeric"></label><button type="submit">Verify</button></form>`,
      ),
      "/signin/plain": html("Nothing here", "<p>No form on this page.</p>"),
      "/signin/account": html("Account", `<p>Signed in</p>`),
    };
    if (url.pathname === "/signin/clicked") {
      checkClicks.count += 1;
      response.end("ok");
      return true;
    }
    if (url.pathname === "/signin/refuse") {
      seen.push({ host: url.hostname, email: url.searchParams.get("email") ?? "", refused: true });
      response.statusCode = 302;
      response.setHeader("location", "/signin/refused");
      response.end();
      return true;
    }
    if (url.pathname === "/signin/check") {
      seen.push({
        host: url.hostname,
        email: url.searchParams.get("email") ?? "",
        password: url.searchParams.get("password") ?? "",
      });
      const ok =
        url.searchParams.get("email") === SIGNIN.username &&
        url.searchParams.get("password") === SIGNIN.password;
      response.statusCode = 302;
      response.setHeader("location", ok ? "/signin/account" : "/signin/frame-form?error=1");
      response.end();
      return true;
    }
    const body = pages[url.pathname];
    if (!body) return false;
    response.end(body);
    return true;
  };
}

/** A `bw` that answers like an unlocked vault holding the login for each of these hosts. */
export async function fakeVaultFor(home, hosts) {
  const vault = await fakeAgentVault(home);
  await vault.reset(hosts.map((host) => ({ ...SIGNIN, host: host.replace(/^www\./, "") })));
  return vault;
}
