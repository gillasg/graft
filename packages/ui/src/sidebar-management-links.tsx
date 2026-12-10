import type { ReactElement } from "react";
import { SidebarIcon } from "./sidebar-icons.js";
import type { ManagementSection } from "./management-types.js";

const LINKS: readonly [ManagementSection, string][] = [
  ["sites", "Sites"],
  ["browser", "Browser & Privacy"],
];

export function SidebarManagementLinks({
  onSelect,
  selected,
}: {
  onSelect(section: ManagementSection): void;
  selected?: ManagementSection | undefined;
}): ReactElement {
  return (
    <nav className="sidebar-management-links" aria-label="Workspace">
      {LINKS.map(([section, label]) => (
        <button
          type="button"
          key={section}
          aria-current={selected === section ? "page" : undefined}
          onClick={() => onSelect(section)}
        >
          <SidebarIcon kind={section === "sites" ? "sites" : "settings"} />
          {label}
        </button>
      ))}
    </nav>
  );
}
