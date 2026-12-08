import test from "node:test";
import assert from "node:assert/strict";
import {
  ProjectCreateRequestSchema,
  ProjectSchema,
  ProjectUpdateRequestSchema,
} from "../dist/projects.js";

const project = {
  projectId: "9f1c2f7e-2a6c-4b0e-9c37-6a2c3f1b7d10",
  name: "Paper Trail",
  folders: ["/home/dev/code/darkmatter/paper-trail"],
  createdAt: "2026-12-08T00:00:00.000Z",
};

test("a project carries instructions and notes, and older records read as empty", () => {
  const older = ProjectSchema.parse(project);
  assert.equal(older.instructions, "");
  assert.deepEqual(older.files, []);
  const full = ProjectSchema.parse({
    ...project,
    instructions: "Cite every page number.",
    files: [{ name: "style.md", text: "Short sentences." }],
  });
  assert.equal(full.instructions, "Cite every page number.");
  assert.equal(full.files[0].name, "style.md");
});

test("create and update accept instructions and files", () => {
  const request = {
    kind: "command",
    requestId: "6a1d2f7e-2a6c-4b0e-9c37-6a2c3f1b7d10",
    operation: "project.create",
    payload: {
      name: "Workspace",
      folders: [],
      instructions: "Be brief.",
      files: [{ name: "notes.txt", text: "Hello" }],
    },
  };
  assert.equal(ProjectCreateRequestSchema.safeParse(request).success, true);
  assert.equal(
    ProjectUpdateRequestSchema.safeParse({
      ...request,
      operation: "project.update",
      payload: { ...request.payload, projectId: project.projectId, folders: ["/tmp"] },
    }).success,
    true,
  );
  assert.equal(
    ProjectCreateRequestSchema.safeParse({
      ...request,
      payload: { name: "x", folders: [], files: [{ name: "", text: "" }] },
    }).success,
    false,
  );
});
