// Local pages for the password-save flow, and a fake Agent Accounts that records saves. Every
// page is a plain server response, like the other browser tests; no real site is touched. The
// passwords are obviously fake and used only here.

export const SAVED = { username: "me@example.com", password: "fake-saved-Passw0rd!" };
export const NEW = { username: "new-user@example.com", password: "fake-new-Passw0rd!" };

const html = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><main><h1>${title}</h1>${body}</main>`;

const form = (passwordName, extra = "", autocomplete = "new-password") => `
  <form id="form" method="post" action="/vault/done">
    <label>Email <input name="email" type="email" autocomplete="username"></label>
    ${extra}
    <label>Password <input id="password" name="${passwordName}" type="password" autocomplete="${autocomplete}"></label>
    <button type="submit">Continue</button>
  </form>`;

// A submit that takes the site's own time: the form stays, then the page moves on.
const slowScript = (ms) => `
  <script>
  document.getElementById("form").addEventListener("submit", (event) => {
    event.preventDefault();
    setTimeout(() => { location.href = "/vault/done"; }, ${ms});
  });
  </script>`;

const replaceScript = (next) => `
  <script>
  document.getElementById("form").addEventListener("submit", (event) => {
    event.preventDefault();
    document.querySelector("main").innerHTML = ${JSON.stringify(next)};
  });
  </script>`;

const CODE_STEP = `
  <p>Enter the code we sent to your email.</p>
  <form onsubmit="event.preventDefault(); document.querySelector('main').innerHTML = '<h2>Email verified</h2><p>Welcome.</p>';">
  <label>Code <input name="code" autocomplete="one-time-code"></label>
  <button type="submit">Verify</button></form>
  <p>Didn't get it? <a href="#">Try again</a></p>`;

// Stack Overflow: the form goes, and a wall asks the user to open the mailed link.
const CHECK_EMAIL = `
  <h2>Check your email</h2>
  <p>We've sent a confirmation email to you.</p>
  <p>Please open this email to finish creating your account.</p>`;

// PyPI behind Fastly: the form goes, and an image captcha takes its place on the same URL.
const FASTLY = `
  <img alt="CAPTCHA image challenge" width="200" height="60" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
  <p>Enter the characters seen in the image below:</p>
  <form><label>Answer <input name="answer"></label><button type="submit">Submit</button></form>`;

const BAD_CODE_STEP = `
  <p>Incorrect code. Try again.</p>
  <form><label>Code <input name="code" autocomplete="one-time-code"></label>
  <button type="submit">Verify</button></form>`;

// Cloudflare's dashboard and Backloggd: the sign-up takes five seconds before the page moves on.
const slowerScript = slowScript(5000);

// A Turnstile check already passed: its frame stays on the form with its answer filled in.
const PASSED_TURNSTILE = `
  <iframe title="Widget containing a Cloudflare security challenge" src="/vault/challenges.cloudflare.com/widget" width="300" height="65"></iframe>
  <input type="hidden" name="cf-turnstile-response" value="passed-token">`;

// Discogs: login.X hands the new account to accounts.X through a blank page that draws the
// "check your email" wall a moment later.
const HOP = `<!doctype html><meta charset="utf-8"><title>Loading</title><main></main>
  <script>setTimeout(() => {
    document.title = "Email Verification Pending";
    document.querySelector("main").innerHTML = "<h2>Check your email</h2><p>We sent a verification link to you. Open it to finish setting up your account.</p>";
  }, 1200);</script>`;

const PAGES = {
  "/vault/instant": html(
    "Create account",
    form("password") + replaceScript("<h2>Account created</h2><p>Welcome.</p>"),
  ),
  "/vault/slow": html("Create account", form("password") + slowScript(3000)),
  "/vault/refused": html(
    "Create account",
    form("password") +
      `<script>
      document.getElementById("form").addEventListener("submit", (event) => {
        event.preventDefault();
        const error = document.createElement("div");
        error.setAttribute("role", "alert");
        error.textContent = "Wrong password";
        document.querySelector("main").prepend(error);
      });
      </script>`,
  ),
  "/vault/code-ok": html("Create account", form("password") + replaceScript(CODE_STEP)),
  "/vault/check-email": html("Create account", form("password") + replaceScript(CHECK_EMAIL)),
  "/vault/fastly": html("Create account", form("password") + replaceScript(FASTLY)),
  "/vault/code-refused": html("Create account", form("password") + replaceScript(BAD_CODE_STEP)),
  // A button whose name says nothing about submitting, still the form's submit button.
  "/vault/button": html(
    "Create account",
    form("password").replace(
      '<button type="submit">Continue</button>',
      `<button id="go" type="submit">Let's go</button>`,
    ) + replaceScript("<h2>Account created</h2>"),
  ),
  // A button that is not a submit control at all: the click itself has to submit.
  "/vault/pointer": html(
    "Create account",
    form("password").replace(
      `<button type="submit">Continue</button>`,
      `<button id="go" type="button">Go</button>`,
    ) +
      `<script>
      document.getElementById("go").addEventListener("click", () => {
        document.querySelector("main").innerHTML = "<h2>Account created</h2>";
      });
      </script>`,
  ),
  "/vault/enter": html(
    "Create account",
    form("password", "", "new-password").replace(
      `<button type="submit">Continue</button>`,
      `<button type="submit">Done</button>`,
    ) + replaceScript("<h2>Account created</h2>"),
  ),
  // An app that swaps the screen without navigating.
  "/vault/spa": html(
    "Create account",
    form("password") +
      `<script>
      document.getElementById("form").addEventListener("submit", (event) => {
        event.preventDefault();
        document.getElementById("form").remove();
        const done = document.createElement("h2");
        done.textContent = "Account created";
        document.querySelector("main").append(done);
      });
      </script>`,
  ),
  "/vault/confirm": html(
    "Create account",
    form(
      "new_password",
      `<label>Confirm password <input name="confirm_password" type="password" autocomplete="new-password"></label>`,
    ) + replaceScript("<h2>Account created</h2>"),
  ),
  // Remembered accounts stand before the form; picking one reveals the password step.
  "/vault/chooser": html(
    "Welcome",
    `<div id="chooser"><h2>Choose an account</h2>
      <button onclick="pick('me@example.com')">me@example.com</button>
      <button onclick="pick('other@example.com')">other@example.com</button></div>
    <div id="signin" hidden>
      <form method="get" action="/vault/chooser/check">
        <label>Email <input name="email" type="email" autocomplete="username" value="me@example.com" readonly></label>
        <label>Password <input name="password" type="password" autocomplete="current-password"></label>
        <button type="submit">Sign in</button>
      </form>
    </div>
    <script>
      function pick(email) {
        document.getElementById("chooser").remove();
        document.getElementById("signin").hidden = false;
        document.querySelector("#signin input[name=email]").value = email;
      }
    </script>`,
  ),
  // The site refuses the password: the password form is shown again with the error.
  "/vault/chooser/rejected": html(
    "Sign in",
    `<p>Wrong password.</p>
    <form method="get" action="/vault/chooser/check">
      <label>Email <input name="email" type="email" autocomplete="username" value="me@example.com" readonly></label>
      <label>Password <input name="password" type="password" autocomplete="current-password"></label>
      <button type="submit">Sign in</button>
    </form>`,
  ),
  "/vault/chooser/check": html(
    "Sign in",
    `<p>Wrong password.</p>
    <form method="get" action="/vault/chooser/check">
      <label>Email <input name="email" type="email" autocomplete="username" value="me@example.com" readonly></label>
      <label>Password <input name="password" type="password" autocomplete="current-password"></label>
      <button type="submit">Sign in</button>
    </form>`,
  ),
  "/vault/chooser/done": html("Signed in", `<p>Signed in as ${SAVED.username}.</p>`),
  // A two-step sign-up: email and password, then username and name on the same page before the
  // account is made. Only the second step's submit creates it.
  "/vault/join": html(
    "Create account",
    form("password") +
      `<script>
      document.getElementById("form").addEventListener("submit", (event) => {
        event.preventDefault();
        document.querySelector("main").innerHTML = '<h2>Almost there</h2><form id="step2">' +
          '<label>Username <input name="username" autocomplete="nickname"></label>' +
          '<label>Full name <input name="fullname" autocomplete="name"></label>' +
          '<button type="submit">Create Account</button></form>';
        document.getElementById("step2").addEventListener("submit", (next) => {
          next.preventDefault();
          document.querySelector("main").innerHTML = "<h2>Account created</h2><p>Welcome.</p>";
        });
      });
      </script>`,
  ),
  // A sign-up the agent finishes after bu.newPassword(): terms to tick, an hCaptcha widget, submit.
  "/vault/signup-terms": html(
    "Create account",
    form("password", "", "new-password").replace(
      '<button type="submit">',
      '<label><input id="terms" type="checkbox"> I agree to the terms</label><textarea name="h-captcha-response" hidden></textarea><button type="submit">',
    ),
  ),
  // CodePen: name, username, email and password on one form; bu.newPassword() fills the password
  // before the agent types the username, so the form had no username when it was first read.
  "/vault/password-first": html(
    "Create account",
    `<form id="form" method="post" action="/vault/done">
      <label>Your Name <input name="name"></label>
      <input aria-label="Choose a username" name="user[username]">
      <label>Email <input name="user[email]" type="email"></label>
      <label>Choose Password <input id="password" name="user[password]" type="password"></label>
      <button type="submit">Submit</button>
    </form>`,
  ),
  // Chess.com: the next step's username field sits hidden in the same form, pre-filled with a
  // random suggestion; the account signs in with the email typed on this step.
  "/vault/hidden-suggestion": html(
    "Create account",
    form(
      "password",
      '<div style="display:none"><label>Username <input name="username" value="RandomSuggestion"></label></div>',
    ),
  ),
  "/vault/done": html("Welcome", "<p>Welcome.</p>"),
  "/vault/slower": html("Create account", form("password", PASSED_TURNSTILE) + slowerScript),
  "/vault/challenges.cloudflare.com/widget": html("Widget", "<p>Success!</p>"),
  "/vault/hop-signup": html(
    "Create account",
    form("password") +
      `<script>document.getElementById("form").addEventListener("submit", (event) => {
        event.preventDefault();
        setTimeout(() => { location.href = "/vault/hop"; }, 1500);
      });</script>`,
  ),
  "/vault/hop": HOP,
  "/vault/popups": html(
    "Links",
    `<a id="blank" href="/vault/popup-one" target="_blank">next</a>
     <button id="win" onclick="window.open('/vault/popup-two', '_blank')">open</button>`,
  ),
  "/vault/popup-one": html("Popup One", "<p>one</p>"),
  "/vault/popup-two": html("Popup Two", "<p>two</p>"),
};

export function vaultRoutes(request, response) {
  const url = new URL(request.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/vault")) return false;
  response.setHeader("content-type", "text/html");
  if (url.pathname === "/vault/chooser/check") {
    const ok = url.searchParams.get("password") === SAVED.password;
    response.statusCode = 302;
    response.setHeader("location", ok ? "/vault/chooser/done" : "/vault/chooser/rejected");
    response.end();
    return true;
  }
  const page = PAGES[url.pathname];
  if (!page) return false;
  response.end(page);
  return true;
}

export { fakeAgentVault as fakeVault } from "./fake-agent-vault.mjs";
