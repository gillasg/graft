import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { LoginService, type ModelAccountOptions } from "./service.js";

/** The user's default model when it is connected, else the first connected provider's model. */
export async function defaultModel(
  options: ModelAccountOptions = {},
): Promise<{ models: Models; model: Model<Api> }> {
  const service = new LoginService(options);
  const models = await service.models();
  const available = await models.getAvailable();
  const preferred = await service.settings.defaultModel();
  const model =
    (preferred &&
      available.find(
        (item) => item.provider === preferred.provider && item.id === preferred.model,
      )) ||
    available[0];
  if (!model)
    throw new Error(
      "No AI model is connected. Run `graft login`, or sign in from Graft's Providers & API Keys page.",
    );
  return { models, model };
}
