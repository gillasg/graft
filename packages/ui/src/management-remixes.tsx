import type { ReactElement } from "react";
import type { ManagementSurfaceProps } from "./management-surface-props.js";

// Manage → Sites → Remixes: mini-apps that combine saved abilities. Made with graft remix create;
// run here, and the combined answer shows in the action note above.

export function SiteRemixes({
  props,
  chatId,
}: {
  props: ManagementSurfaceProps;
  chatId: string;
}): ReactElement | null {
  const remixes = props.snapshot?.remixes ?? [];
  if (!remixes.length) return null;
  return (
    <section className="management-remixes">
      <h3>Remixes</h3>
      <ul>
        {remixes.map((remix) => (
          <li key={remix.name} className="management-remix">
            <strong>{remix.name}</strong> <span className="management-subtle">{remix.pattern}</span>
            <span className="management-subtle"> · {remix.parts.join(", ")}</span>
            {remix.schedule && <span className="management-subtle"> · {remix.schedule}</span>}
            <button
              type="button"
              onClick={() => props.onAction(chatId, "run_remix", { name: remix.name })}
            >
              Run
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
