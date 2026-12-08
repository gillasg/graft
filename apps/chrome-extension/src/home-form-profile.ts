import type { DaemonUiResponse } from "@graft/protocol";
import type { FormField } from "@graft/ui";
import type { UiClient } from "./ui-client-core.js";

type PersonaAction = "persona-use" | "persona-create" | "persona-delete";

interface FormProfileViewProps {
  formProfile: FormField[];
  formProfileRefused?: string;
  onFormFieldSave(field: string, value: string): void;
  onFormFieldRemove(field: string): void;
  persona?: { active: string; personas: string[] };
  onPersona(action: PersonaAction, name: string): void;
}

// Settings → Forms: the form profile lives in browserkit's data folder, behind the daemon. Home
// reads it when Settings opens and sends each edit; the answer is always the whole profile.

export class HomeFormProfile {
  fields: FormField[] = [];
  refused: string | undefined;
  persona: { active: string; personas: string[] } | undefined;
  private loaded = false;

  constructor(
    private readonly options: {
      client(): UiClient | undefined;
      onChange(): void;
      onError(message: string): void;
    },
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    await this.send({ action: "read" });
  }

  save(field: string, value: string): Promise<void> {
    return this.send({ action: "save", field, value });
  }

  remove(field: string): Promise<void> {
    return this.send({ action: "remove", field });
  }

  /** What My Details shows: the active persona's fields, the personas, and the edits. */
  viewProps(): FormProfileViewProps {
    return {
      formProfile: this.fields,
      ...(this.refused ? { formProfileRefused: this.refused } : {}),
      onFormFieldSave: (field: string, value: string) => void this.save(field, value),
      onFormFieldRemove: (field: string) => void this.remove(field),
      ...(this.persona ? { persona: this.persona } : {}),
      onPersona: (action: PersonaAction, name: string) => void this.personaAction(action, name),
    };
  }

  /** Switch, add or delete a persona; the answer is the (new) active persona's profile. */
  personaAction(
    action: "persona-use" | "persona-create" | "persona-delete",
    name: string,
  ): Promise<void> {
    return this.send({ action, persona: name });
  }

  private async send(payload: {
    action: "read" | "save" | "remove" | "persona-use" | "persona-create" | "persona-delete";
    field?: string;
    value?: string;
    persona?: string;
  }): Promise<void> {
    const client = this.options.client();
    if (!client) return;
    try {
      const requestId = crypto.randomUUID();
      const after = client.send({
        kind: "command",
        requestId,
        operation: "settings.form-profile",
        payload,
      });
      const response = await client.waitFor(
        (message) => isCommandResponse(message, requestId),
        after,
      );
      if (response.kind === "command.failed") throw new Error(response.message);
      if (response.kind !== "command.completed" || response.result.kind !== "settings.form-profile")
        throw new Error("Unexpected form profile answer.");
      this.fields = response.result.fields;
      this.refused = response.result.refused;
      const { persona, personas } = response.result;
      this.persona = persona && personas ? { active: persona, personas } : undefined;
      this.options.onChange();
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : String(error));
    }
  }
}

function isCommandResponse(
  message: DaemonUiResponse,
  requestId: string,
): message is Extract<DaemonUiResponse, { kind: "command.completed" | "command.failed" }> {
  return (
    (message.kind === "command.completed" || message.kind === "command.failed") &&
    message.requestId === requestId
  );
}
