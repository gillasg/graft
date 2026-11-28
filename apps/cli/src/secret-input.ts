import { createInterface } from "node:readline";

// Reads a secret (a password, an App Password, a two-factor key) for the command line: from a
// pipe as the first line, or typed at a terminal with nothing echoed. It is never an argument, so
// it never shows in the shell's history or a process listing.

export async function readSecret(prompt: string, input = process.stdin): Promise<string> {
  if (!input.isTTY) return (await firstLine(input)).trim();
  process.stderr.write(prompt);
  const raw = input as NodeJS.ReadStream & { setRawMode?(on: boolean): void };
  raw.setRawMode?.(true);
  try {
    return await typed(raw);
  } finally {
    raw.setRawMode?.(false);
    process.stderr.write("\n");
  }
}

function typed(input: NodeJS.ReadStream): Promise<string> {
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return done(() => resolve(value));
        if (char === "\u0003") return done(() => reject(new Error("Cancelled")));
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    const done = (finish: () => void) => {
      input.off("data", onData);
      input.pause();
      finish();
    };
    input.resume();
    input.on("data", onData);
  });
}

function firstLine(input: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve) => {
    const lines = createInterface({ input });
    let first: string | undefined;
    lines.once("line", (line) => {
      first = line;
      lines.close();
    });
    lines.once("close", () => resolve(first ?? ""));
  });
}

/** A yes/no question at a terminal; anything but y or yes is no, and no terminal is always no. */
export async function confirmAtTerminal(question: string, input = process.stdin): Promise<boolean> {
  if (!input.isTTY) return false;
  const lines = createInterface({ input, output: process.stderr });
  const answer = await new Promise<string>((resolve) => lines.question(question, resolve));
  lines.close();
  return /^y(es)?$/i.test(answer.trim());
}
