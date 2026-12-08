import { readFile } from "node:fs/promises";
import { flag, has, type Args } from "browserkit/dist/args.js";
import { out, printJson } from "browserkit/dist/output.js";
import type { Command } from "browserkit/dist/usage.js";
import type { DaemonHost } from "./host.js";

// `graft decide`: one closed-set question (yes/no, one of a few choices, a 1-5 score) answered by
// the decision model chosen on the Models page. One fast call that returns probabilities, for
// scripts, sweeps and watcher gates that need a verdict, not prose.

type Question = Record<string, unknown>;

/** The question `decide` sends, from its flags. */
export function decideQuestion(text: string, choices?: string, score?: boolean): Question {
  if (score) return { type: "score", instructions: text, criteria: ["1", "2", "3", "4", "5"] };
  if (choices) {
    const names = choices
      .split(",")
      .map((choice) => choice.trim())
      .filter(Boolean);
    if (names.length < 2) throw new Error("--choices needs at least two, comma separated");
    return {
      type: "choice",
      instructions: text,
      criteria: Object.fromEntries(names.map((name) => [name, name])),
    };
  }
  return { type: "bool", instructions: text, criteria: { true: "yes", false: "no" } };
}

async function stateFrom(value: string | undefined): Promise<Record<string, unknown>> {
  if (!value) return {};
  const text = value.startsWith("@") ? await readFile(value.slice(1), "utf8") : value;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { text };
  }
}

async function decide(host: DaemonHost, args: Args): Promise<number> {
  const text = args.positional.join(" ").trim();
  if (!text) throw new Error('Usage: graft decide "<question>" [--about <json|@file>]');
  const question = decideQuestion(text, flag(args, "choices"), has(args, "score"));
  const reply = await host.decide(await stateFrom(flag(args, "about")), { answer: question });
  if (reply.error) throw new Error(String(reply.error));
  const result = (reply.message ?? {}) as {
    answers?: Record<string, Record<string, unknown>>;
    errorMessage?: string;
    provider?: string;
    model?: string;
  };
  if (result.errorMessage) throw new Error(result.errorMessage);
  const answer = result.answers?.answer;
  if (has(args, "json")) printJson({ answer, model: `${result.provider}/${result.model}` });
  else out(describe(answer));
  return 0;
}

function describe(answer: Record<string, unknown> | undefined): string {
  if (!answer) return "No answer.";
  if (answer.type === "bool") {
    const p = Number(answer.probability);
    return `${p >= 0.5 ? "yes" : "no"} (${Math.round(p * 100)}% yes)`;
  }
  if (answer.type === "choice")
    return `${String(answer.choice)} (${Math.round(Number(answer.confidence) * 100)}% sure)`;
  return `${String(answer.score)} (${Math.round(Number(answer.confidence) * 100)}% sure)`;
}

export function decideCommands(host: DaemonHost): Command[] {
  return [
    {
      name: "decide",
      group: "Models",
      summary: "ask the decision model a yes/no, choice or 1-5 question",
      help: `Usage: graft decide "<question>" [--about <json|@file>] [--choices a,b,c | --score] [--json]

One fast call to the decision model picked on the Models page (gemini-decision-1 through
OpenCode Go or OpenCode, or the free jev-1.13-free). Without --choices or --score it answers
yes or no with a probability. --about gives the facts to judge, as JSON or @file. Its cost is
counted in Graft's spend.`,
      run: (args) => decide(host, args),
    },
  ];
}
