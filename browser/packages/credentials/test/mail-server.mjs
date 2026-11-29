import { createServer } from "node:net";

// A real loopback IMAP + SMTP server for tests: enough of both protocols for the Agent Inbox,
// with every command it saw kept so a test can prove what was (and was not) sent.

export function mailMessage({
  from,
  to = "agent@example.org",
  subject,
  text,
  html,
  date = new Date(),
}) {
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: <${Math.random().toString(36).slice(2)}@test>`,
    "MIME-Version: 1.0",
  ];
  if (html && text) {
    return [
      ...headers,
      'Content-Type: multipart/alternative; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      text,
      "--b1",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      html.replace(/=/g, "=3D"),
      "--b1--",
      "",
    ].join("\r\n");
  }
  return [
    ...headers,
    `Content-Type: text/${html ? "html" : "plain"}; charset=utf-8`,
    "",
    html ?? text,
    "",
  ].join("\r\n");
}

export async function startMailServer({
  user = "agent@example.org",
  password = "app-pass",
  tokens = [],
} = {}) {
  const state = { messages: [], appended: [], sent: [], commands: [], logins: 0, tokens };
  const imap = createServer((socket) => imapSession(socket, state, user, password));
  const smtp = createServer((socket) => smtpSession(socket, state, user, password));
  await Promise.all([listen(imap), listen(smtp)]);
  return {
    state,
    imapPort: imap.address().port,
    smtpPort: smtp.address().port,
    add(message) {
      state.messages.push({ uid: state.messages.length + 1, raw: Buffer.from(message, "utf8") });
    },
    close: () => Promise.all([close(imap), close(smtp)]),
  };
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}
function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function lineReader(socket, onLine) {
  let buffer = Buffer.alloc(0);
  let need = 0;
  let onBytes;
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (need) {
        if (buffer.length < need) return;
        const bytes = buffer.subarray(0, need);
        buffer = buffer.subarray(need);
        need = 0;
        onBytes(bytes);
        continue;
      }
      const end = buffer.indexOf("\r\n");
      if (end < 0) return;
      const line = buffer.subarray(0, end).toString("utf8");
      buffer = buffer.subarray(end + 2);
      onLine(line, (size, then) => {
        need = size;
        onBytes = then;
      });
    }
  });
  socket.on("error", () => undefined);
}

function imapSession(socket, state, user, password) {
  socket.write("* OK test IMAP ready\r\n");
  let authed = false;
  let appending;
  let oauthStep;
  lineReader(socket, (line, readBytes) => {
    if (appending) {
      // The empty line after an APPEND literal ends that command.
      const tag = appending;
      appending = undefined;
      return socket.write(`${tag} OK [APPENDUID 1 1] appended\r\n`);
    }
    const [tag, ...rest] = line.split(" ");
    const command = rest.join(" ");
    if (oauthStep) return oauthStep(line);
    state.commands.push(
      command.replace(/^LOGIN .*/i, "LOGIN ***").replace(/^(AUTHENTICATE XOAUTH2) .*/i, "$1 ***"),
    );
    const ok = (text = "done") => socket.write(`${tag} OK ${text}\r\n`);
    if (/^LOGIN /i.test(command)) {
      const [, name, pass] = command.match(/^LOGIN "(.*?)" "(.*?)"$/i) ?? [];
      if (name === user && pass === password) {
        authed = true;
        state.logins += 1;
        return ok("logged in");
      }
      return socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
    }
    if (/^AUTHENTICATE XOAUTH2 /i.test(command)) {
      if (xoauthOk(command.slice(21), user, state)) {
        authed = true;
        state.logins += 1;
        return ok("authenticated");
      }
      socket.write("+ eyJzdGF0dXMiOiI0MDEifQ==\r\n");
      oauthStep = (reply) => {
        oauthStep = undefined;
        state.commands.push(`CONTINUE ${JSON.stringify(reply)}`);
        socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      };
      return;
    }
    if (/^LOGOUT/i.test(command)) {
      socket.write("* BYE\r\n");
      ok();
      return socket.end();
    }
    if (/^NOOP/i.test(command)) return ok();
    if (!authed) return socket.write(`${tag} NO not authenticated\r\n`);
    if (/^SELECT /i.test(command)) {
      socket.write(`* ${state.messages.length} EXISTS\r\n`);
      return ok("[READ-WRITE] selected");
    }
    if (/^LIST /i.test(command)) {
      socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
      socket.write('* LIST (\\HasNoChildren \\Drafts) "/" "[Gmail]/Drafts"\r\n');
      return ok();
    }
    if (/^UID SEARCH/i.test(command)) {
      const from = command.match(/FROM "([^"]*)"/i)?.[1]?.toLowerCase();
      const text = command.match(/TEXT "([^"]*)"/i)?.[1]?.toLowerCase();
      const uids = state.messages
        .filter((message) => {
          const raw = message.raw.toString("utf8").toLowerCase();
          const sender = raw.match(/^from: .*$/m)?.[0] ?? "";
          return (!from || sender.includes(from)) && (!text || raw.includes(text));
        })
        .map((message) => message.uid);
      socket.write(`* SEARCH ${uids.join(" ")}\r\n`);
      return ok();
    }
    if (/^UID FETCH/i.test(command)) {
      const wanted = new Set(command.split(" ")[2].split(",").map(Number));
      for (const [index, message] of state.messages.entries()) {
        if (!wanted.has(message.uid)) continue;
        socket.write(
          `* ${index + 1} FETCH (UID ${message.uid} BODY[]<0> {${message.raw.length}}\r\n`,
        );
        socket.write(message.raw);
        socket.write(")\r\n");
      }
      return ok();
    }
    if (/^APPEND /i.test(command)) {
      const size = Number(command.match(/\{(\d+)\}$/)?.[1]);
      const folder = command.match(/^APPEND "([^"]+)"/i)?.[1];
      socket.write("+ go ahead\r\n");
      return readBytes(size, (bytes) => {
        state.appended.push({ folder, raw: bytes.toString("utf8") });
        appending = tag;
      });
    }
    socket.write(`${tag} BAD unknown\r\n`);
  });
}

function smtpSession(socket, state, user, password) {
  socket.write("220 test SMTP ready\r\n");
  let data;
  let envelope = { from: "", to: [] };
  let oauthStep;
  lineReader(socket, (line) => {
    if (oauthStep) return oauthStep(line);
    if (data !== undefined) {
      if (line === ".") {
        state.sent.push({ ...envelope, raw: data.join("\r\n") });
        data = undefined;
        envelope = { from: "", to: [] };
        return socket.write("250 queued\r\n");
      }
      data.push(line);
      return;
    }
    if (/^EHLO/i.test(line)) return socket.write("250-test\r\n250 AUTH PLAIN\r\n");
    if (/^AUTH PLAIN /i.test(line)) {
      const [, name, pass] = Buffer.from(line.slice(11), "base64").toString("utf8").split("\0");
      return socket.write(name === user && pass === password ? "235 ok\r\n" : "535 bad\r\n");
    }
    if (/^AUTH XOAUTH2 /i.test(line)) {
      if (xoauthOk(line.slice(13), user, state)) return socket.write("235 ok\r\n");
      oauthStep = (reply) => {
        oauthStep = undefined;
        state.commands.push(`SMTP CONTINUE ${JSON.stringify(reply)}`);
        socket.write("535 5.7.8 bad token\r\n");
      };
      return socket.write("334 eyJzdGF0dXMiOiI0MDEifQ==\r\n");
    }
    if (/^MAIL FROM:/i.test(line)) {
      envelope.from = line.slice(10);
      return socket.write("250 ok\r\n");
    }
    if (/^RCPT TO:/i.test(line)) {
      envelope.to.push(line.slice(8));
      return socket.write("250 ok\r\n");
    }
    if (/^DATA/i.test(line)) {
      data = [];
      return socket.write("354 go\r\n");
    }
    if (/^QUIT/i.test(line)) {
      socket.write("221 bye\r\n");
      return socket.end();
    }
    socket.write("502 no\r\n");
  });
}

function xoauthOk(encoded, user, state) {
  const text = Buffer.from(encoded, "base64").toString("utf8");
  const match = text.match(/^user=(.*)\x01auth=Bearer (.*)\x01\x01$/);
  return Boolean(match && match[1] === user && state.tokens.includes(match[2]));
}
