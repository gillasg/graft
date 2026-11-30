// The caller-facing face of an ability: what a caller needs to choose and call it, without its
// code or recorded values. The OpenAPI emitter lists these under x-abilities.

import { contentDigest } from "./ability-digest.js";
import type { Ability } from "./abilities.js";
import type { AbilityWrite } from "./ability-effects.js";
import { abilityEffect, type CallEffect } from "./effect.js";

export interface PublicAbility {
  name: string;
  site: string;
  description?: string;
  effect: CallEffect;
  inputs: Record<string, unknown>;
  outputs?: Record<string, unknown>;
  preconditions?: unknown;
  /** The write inventory, when the ability has one. */
  writes?: AbilityWrite[];
  ways: string[];
  /** A digest of the private content, so two versions are told apart without exposing it. */
  digest: string;
}

/** What a caller needs to choose and call this ability, without its code or recorded values. */
export function publicAbility(ability: Ability): PublicAbility {
  const writes = ability.writes;
  return {
    name: ability.name,
    site: ability.site,
    ...(ability.description ? { description: ability.description } : {}),
    effect: abilityEffect(ability),
    inputs: ability.inputs,
    ...(ability.outputs ? { outputs: ability.outputs } : {}),
    ...(ability.preconditions ? { preconditions: ability.preconditions } : {}),
    ...(writes ? { writes } : {}),
    ways: ability.ways.map((way) => way.kind),
    digest: contentDigest(ability),
  };
}
