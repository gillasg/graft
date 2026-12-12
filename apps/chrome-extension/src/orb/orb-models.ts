import type { ComposerModel } from "@graft/ui";
import type { OrbSession } from "./orb-session.js";
import type { OrbCatalogModel } from "./orb-session.js";
import type { OrbViewModel } from "./orb-view.js";

// The model row under the field: the catalog and the choice the next send would use, kept in
// the session so a new chat starts with the picker's model and effort from the first message.

function applyChoice(model: OrbViewModel, chosen: OrbCatalogModel, thinkingLevel: string): void {
  model.model = { provider: chosen.provider, id: chosen.id, name: chosen.name };
  model.thinkingLevels = chosen.thinkingLevels;
  model.thinkingLevel = thinkingLevel;
}

/** Load the catalog into the box; absent until it answers, and the box never waits on it. */
export async function loadOrbModels(
  session: OrbSession,
  model: OrbViewModel,
  render: () => void,
): Promise<void> {
  try {
    const { catalog, model: chosen, thinkingLevel } = await session.catalogChoice();
    model.models = catalog.models;
    applyChoice(model, chosen, thinkingLevel);
  } catch {
    return;
  }
  render();
}

export function selectOrbModel(
  session: OrbSession,
  model: OrbViewModel,
  render: () => void,
  chosen: ComposerModel,
): void {
  session.selectModel(chosen);
  applyChoice(model, chosen, chosen.defaultThinkingLevel);
  render();
}

export function selectOrbThinking(
  session: OrbSession,
  model: OrbViewModel,
  render: () => void,
  level: string,
): void {
  session.selectThinking(level);
  model.thinkingLevel = level;
  render();
}
