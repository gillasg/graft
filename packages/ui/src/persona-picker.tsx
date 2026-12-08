import { useState, type FormEvent, type ReactElement } from "react";
import { SettingsGroup } from "./settings-list.js";

// Personas: named identities (personal, research, work), each with its own form profile and
// saved logins. The fields below the picker are the active persona's. No payment details.

export interface PersonaPickerProps {
  active: string;
  personas: readonly string[];
  onUse(name: string): void;
  onCreate(name: string): void;
  onDelete(name: string): void;
}

export function PersonaPicker(props: PersonaPickerProps): ReactElement {
  const [draft, setDraft] = useState("");
  const name = draft.trim().toLowerCase();
  return (
    <SettingsGroup
      title="Persona"
      footer="Each persona keeps its own details and saved logins; the agent fills and signs in as the active one."
    >
      {props.personas.map((persona) => (
        <li key={persona} className="settings-row persona-row">
          <span className="settings-row-text">
            {persona}
            {persona === props.active ? " (active)" : ""}
          </span>
          {persona !== props.active && (
            <button type="button" className="graft-button" onClick={() => props.onUse(persona)}>
              Use
            </button>
          )}
          {persona !== props.active && persona !== "default" && (
            <button type="button" className="graft-button" onClick={() => props.onDelete(persona)}>
              Delete
            </button>
          )}
        </li>
      ))}
      <li className="settings-row persona-row">
        <form
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (!name) return;
            props.onCreate(name);
            setDraft("");
          }}
        >
          <input
            id="persona-new-name"
            className="settings-row-input"
            aria-label="New persona"
            placeholder="New persona, e.g. work"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="graft-button" disabled={!name}>
            Add
          </button>
        </form>
      </li>
    </SettingsGroup>
  );
}
