// Contract guard on repair: a repair may add or tighten outputs, but may never widen inputs,
// turn a read into a write, move to another site or change sign-in needs. Weakening an output
// needs a written reason. Writes: unverifiable ones are never repaired or retried.

export interface FieldContract {
  type?: string;
  required?: boolean;
  enum?: string[];
}

export interface OperationContract {
  site: string;
  effect: "read" | "write" | "irreversible";
  requiresLogin: boolean;
  inputs: Record<string, FieldContract>;
  outputs: Record<string, FieldContract>;
}

export interface RepairContractOptions {
  /** Required to drop or loosen an existing output field. */
  outputObligationWeakenedReason?: string;
}

export interface RepairContractResult {
  ok: boolean;
  violations: string[];
  /** Output weakenings allowed by the written reason. */
  weakened: string[];
}

const EFFECT_RANK = { read: 0, write: 1, irreversible: 2 } as const;

function enumWidened(before: FieldContract, after: FieldContract): boolean {
  if (!before.enum) return false;
  if (!after.enum) return true;
  return after.enum.some((value) => !before.enum?.includes(value));
}

function inputViolations(before: OperationContract, after: OperationContract): string[] {
  const out: string[] = [];
  for (const [name, field] of Object.entries(after.inputs)) {
    const old = before.inputs[name];
    if (!old) out.push(`adds input "${name}"`);
    else if (old.type !== field.type) out.push(`changes input "${name}" type`);
    else if (enumWidened(old, field)) out.push(`widens input "${name}" choices`);
  }
  for (const [name, field] of Object.entries(before.inputs))
    if (!after.inputs[name] && field.required) out.push(`drops required input "${name}"`);
  return out;
}

function outputWeakenings(before: OperationContract, after: OperationContract): string[] {
  const out: string[] = [];
  for (const [name, field] of Object.entries(before.outputs)) {
    const next = after.outputs[name];
    if (!next) out.push(`drops output "${name}"`);
    else if (field.required && !next.required) out.push(`makes output "${name}" optional`);
    else if (field.type !== next.type) out.push(`changes output "${name}" type`);
    else if (enumWidened(field, next)) out.push(`loosens output "${name}" choices`);
  }
  return out;
}

function identityViolations(before: OperationContract, after: OperationContract): string[] {
  const out: string[] = [];
  if (before.site !== after.site) out.push(`changes site ${before.site} -> ${after.site}`);
  if (EFFECT_RANK[after.effect] !== EFFECT_RANK[before.effect])
    out.push(`changes effect ${before.effect} -> ${after.effect}`);
  if (before.requiresLogin !== after.requiresLogin) out.push("changes login requirement");
  return out;
}

export function validateRepairContract(
  before: OperationContract,
  after: OperationContract,
  options: RepairContractOptions = {},
): RepairContractResult {
  const violations = [...identityViolations(before, after), ...inputViolations(before, after)];
  const weakenings = outputWeakenings(before, after);
  const reason = options.outputObligationWeakenedReason?.trim();
  if (weakenings.length && !reason)
    violations.push(...weakenings.map((item) => `${item} without a written reason`));
  return {
    ok: violations.length === 0,
    violations,
    weakened: reason ? weakenings : [],
  };
}

export type WriteRepairAction =
  "repair_read" | "refuse" | "read_back_first" | "finish_once" | "done";

export interface WriteRepairState {
  effect: OperationContract["effect"];
  /** Can the write's outcome be read back from the site? */
  verifiable: boolean;
  /** Result of reading the site back, when done: true = already applied. */
  readBack?: boolean;
  /** Times the write was already finished by repair. */
  finishAttempts: number;
}

/** Reads repair freely; writes read back first and are finished at most once. */
export function writeRepairAction(state: WriteRepairState): WriteRepairAction {
  if (state.effect === "read") return "repair_read";
  if (!state.verifiable) return "refuse";
  if (state.readBack === undefined) return "read_back_first";
  if (state.readBack) return "done";
  return state.finishAttempts >= 1 ? "refuse" : "finish_once";
}
