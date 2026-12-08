import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  activePersona,
  createPersona,
  deletePersona,
  personaHome,
  readPersonas,
  usePersona,
} from "../dist/personas.js";
import { handleProfileRequest } from "../dist/profile.js";

const fresh = () => mkdtemp(join(tmpdir(), "personas-"));

test("a new home has only the default persona, living in the home folder itself", async () => {
  const home = await fresh();
  assert.deepEqual((await readPersonas(home)).active, "default");
  assert.deepEqual(await activePersona(home), { name: "default", home });
});

test("form profiles stay apart between personas", async () => {
  const home = await fresh();
  await createPersona(home, "work", "Work");
  await handleProfileRequest({ profile: "save", values: { email: "me@home.test" } }, home);
  await usePersona(home, "work");
  const work = await activePersona(home);
  assert.equal(work.home, personaHome(home, "work"));
  assert.notEqual(work.home, home);
  assert.deepEqual(await handleProfileRequest({ profile: "fields" }, work.home), { fields: [] });
  await handleProfileRequest({ profile: "save", values: { email: "me@work.test" } }, work.home);
  assert.deepEqual(await handleProfileRequest({ profile: "values", keys: ["email"] }, home), {
    values: { email: "me@home.test" },
  });
  assert.deepEqual(await handleProfileRequest({ profile: "values", keys: ["email"] }, work.home), {
    values: { email: "me@work.test" },
  });
});

test("names are checked, payment personas refused, and the active one cannot be deleted", async () => {
  const home = await fresh();
  await assert.rejects(createPersona(home, "Bad Name"), /INVALID_INPUT/);
  await assert.rejects(createPersona(home, "card-1"), /payment/);
  await createPersona(home, "research");
  await assert.rejects(createPersona(home, "research"), /already exists/);
  await assert.rejects(usePersona(home, "nope"), /NOT_FOUND/);
  await usePersona(home, "research");
  await assert.rejects(deletePersona(home, "research"), /in use/);
  await assert.rejects(deletePersona(home, "default"), /stays/);
  await usePersona(home, "default");
  const book = await deletePersona(home, "research");
  assert.deepEqual(
    book.personas.map((item) => item.name),
    ["default"],
  );
});
