import {
  activePersona,
  browserkitHome,
  createPersona,
  deletePersona,
  readPersonas,
  readProfile,
  removeProfileField,
  saveProfileValues,
  usePersona,
} from "@browserkit/tools/host";

// Settings → Forms: the user's own view of the form profile bu.fillProfile() fills from, for the
// active persona. It is the one copy in browserkit's data folder; the agent only ever sees the
// field names. Switching persona here switches which profile and saved logins the agent uses.

export interface FormProfileChange {
  action: "read" | "save" | "remove" | "persona-use" | "persona-create" | "persona-delete";
  field?: string | undefined;
  value?: string | undefined;
  persona?: string | undefined;
}

const PERSONA_ACTIONS = {
  "persona-use": usePersona,
  "persona-create": createPersona,
  "persona-delete": deletePersona,
} as const;

export async function applyFormProfile(change: FormProfileChange): Promise<{
  kind: "settings.form-profile";
  fields: { name: string; value: string }[];
  refused?: string;
  persona: string;
  personas: string[];
}> {
  const root = browserkitHome();
  const personaAction = PERSONA_ACTIONS[change.action as keyof typeof PERSONA_ACTIONS];
  if (personaAction && change.persona) await personaAction(root, change.persona);
  const persona = await activePersona(root);
  let refused: string | undefined;
  if (change.action === "save" && change.field) {
    const kept = await saveProfileValues(persona.home, { [change.field]: change.value ?? "" });
    refused = kept.refused[0]?.reason;
  }
  if (change.action === "remove" && change.field)
    await removeProfileField(persona.home, change.field);
  const profile = await readProfile(persona.home);
  return {
    kind: "settings.form-profile",
    fields: Object.entries(profile).map(([name, value]) => ({ name, value })),
    ...(refused ? { refused } : {}),
    persona: persona.name,
    personas: (await readPersonas(root)).personas.map((item) => item.name),
  };
}
