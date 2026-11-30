import type { ReactElement } from "react";
import { developerModeKey, useAgentFlag } from "./agent-tab-view.js";
import { SettingsGroup, SwitchRow, ValueRow } from "./settings-list.js";

// Advanced: the one place for internals. Developer mode and the CLI.

export function AdvancedSettings(): ReactElement {
  const [developer, setDeveloper] = useAgentFlag(developerModeKey);
  return (
    <div className="settings-groups">
      <SettingsGroup title="Developer">
        <SwitchRow
          label="Developer mode"
          detail="Shows Pi's tools and the context ring in the side panel's composer."
          checked={developer}
          onChange={setDeveloper}
        />
      </SettingsGroup>
      <SettingsGroup
        title="Command line"
        footer="The graft command does everything Manage does, from a terminal or another agent."
      >
        <ValueRow label="Run a skill" value={<code>graft abilities run</code>} />
        <ValueRow label="Change agent settings" value={<code>graft settings set</code>} />
      </SettingsGroup>
    </div>
  );
}
