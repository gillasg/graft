import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Personas: named identities the agent works as (personal, research, work). Each one has its own
// folder for the form profile and the saved-login vault profile, so a fill or sign-in under one
// never sees another's values. "default" is the home folder itself, so nothing moves for a user
// who never makes a persona. Personas hold no payment cards or billing details: card and bank
// fields are refused by the form profile, and nothing here stores them.

export const DEFAULT_PERSONA = "default";

export interface Persona {
  name: string;
  label?: string;
  createdAt: string;
}

export interface PersonaBook {
  active: string;
  personas: Persona[];
}

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const PAYMENT = /card|billing|payment|iban|cvv|cvc|bank|upi/i;

export const personasPath = (home: string): string => join(home, "personas.json");

/** The folder a persona's form profile and vault profile live in. */
export function personaHome(home: string, name: string): string {
  return name === DEFAULT_PERSONA ? home : join(home, "personas", checkName(name));
}

export function checkName(name: string): string {
  if (!NAME.test(name))
    throw new Error(
      `INVALID_INPUT: persona "${name}": use 1-32 lowercase letters, digits or dashes, starting with a letter`,
    );
  if (PAYMENT.test(name))
    throw new Error(`INVALID_INPUT: persona "${name}": personas never hold payment details`);
  return name;
}

export async function readPersonas(home: string): Promise<PersonaBook> {
  const fallback: PersonaBook = {
    active: DEFAULT_PERSONA,
    personas: [{ name: DEFAULT_PERSONA, createdAt: "" }],
  };
  try {
    const value = JSON.parse(await readFile(personasPath(home), "utf8")) as Partial<PersonaBook>;
    const personas = (Array.isArray(value.personas) ? value.personas : []).filter(
      (item): item is Persona => typeof item?.name === "string" && NAME.test(item.name),
    );
    if (!personas.some((item) => item.name === DEFAULT_PERSONA))
      personas.unshift(fallback.personas[0] as Persona);
    const active = personas.some((item) => item.name === value.active)
      ? String(value.active)
      : DEFAULT_PERSONA;
    return { active, personas };
  } catch {
    return fallback;
  }
}

async function writePersonas(home: string, book: PersonaBook): Promise<void> {
  await mkdir(home, { recursive: true });
  const path = personasPath(home);
  await writeFile(`${path}.tmp`, JSON.stringify(book, null, 2) + "\n");
  await rename(`${path}.tmp`, path);
}

export async function createPersona(
  home: string,
  name: string,
  label?: string,
): Promise<PersonaBook> {
  checkName(name);
  const book = await readPersonas(home);
  if (book.personas.some((item) => item.name === name))
    throw new Error(`INVALID_INPUT: persona "${name}" already exists`);
  book.personas.push({
    name,
    ...(label ? { label: label.slice(0, 80) } : {}),
    createdAt: new Date().toISOString(),
  });
  await mkdir(personaHome(home, name), { recursive: true });
  await writePersonas(home, book);
  return book;
}

export async function usePersona(home: string, name: string): Promise<PersonaBook> {
  const book = await readPersonas(home);
  if (!book.personas.some((item) => item.name === name))
    throw new Error(`NOT_FOUND: no persona "${name}" (graft persona list)`);
  book.active = name;
  await writePersonas(home, book);
  return book;
}

/** Removes a persona and its folder. The default persona and the active one stay. */
export async function deletePersona(home: string, name: string): Promise<PersonaBook> {
  if (name === DEFAULT_PERSONA) throw new Error("INVALID_INPUT: the default persona stays");
  const book = await readPersonas(home);
  if (!book.personas.some((item) => item.name === name))
    throw new Error(`NOT_FOUND: no persona "${name}"`);
  if (book.active === name)
    throw new Error(`INVALID_INPUT: "${name}" is in use; switch first (graft persona use default)`);
  book.personas = book.personas.filter((item) => item.name !== name);
  await rm(personaHome(home, name), { recursive: true, force: true });
  await writePersonas(home, book);
  return book;
}

/** The active persona and its folder: what fills, sign-ins and new chats are attributed to. */
export async function activePersona(home: string): Promise<{ name: string; home: string }> {
  const { active } = await readPersonas(home);
  return { name: active, home: personaHome(home, active) };
}
