import { SqliteProjectStore } from "@graft/store";
import type { ProjectRecord } from "@graft/domain";
import type { ProjectDto, ProjectFileDto } from "@graft/protocol";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
export class ProjectService {
  private readonly store: SqliteProjectStore;
  constructor(private readonly directory: string) {
    this.store = new SqliteProjectStore(directory);
  }
  list(): ProjectDto[] {
    return this.store.list().map(withDefaults);
  }
  get(id: string): ProjectDto {
    const project = this.store.get(id);
    if (!project) throw new Error("Project not found.");
    return withDefaults(project);
  }
  async create(
    name: string,
    sources: string[],
    instructions = "",
    files: readonly ProjectFileDto[] = [],
  ): Promise<ProjectDto> {
    if (this.list().length >= 500) throw new Error("The project limit has been reached.");
    const projectId = randomUUID();
    if (!sources.length) {
      const folder = join(this.directory, "projects", projectId);
      await mkdir(folder, { recursive: true });
      sources = [folder];
    }
    const folders = await validateFolders(sources);
    const saved = this.store.create({
      projectId,
      name: name.trim(),
      folders,
      instructions: instructions.slice(0, 20_000),
      files: cleanFiles(files),
      createdAt: new Date().toISOString(),
    });
    const project = withDefaults(saved);
    await writeProjectContext(project);
    return project;
  }
  async update(
    id: string,
    name: string,
    sources: string[],
    instructions?: string,
    files?: readonly ProjectFileDto[],
  ): Promise<ProjectDto> {
    const project = this.get(id);
    if (!sources.length) throw new Error("Choose at least one source folder.");
    const saved = this.store.update({
      ...project,
      name: name.trim(),
      folders: await validateFolders(sources),
      ...(instructions !== undefined ? { instructions: instructions.slice(0, 20_000) } : {}),
      ...(files !== undefined ? { files: cleanFiles(files) } : {}),
    });
    const updated = withDefaults(saved);
    await writeProjectContext(updated);
    return updated;
  }
  close(): void {
    this.store.close();
  }
}
export { pickProjectFolder } from "./project-folder-picker.js";

function withDefaults(project: ProjectRecord): ProjectDto {
  return {
    ...project,
    instructions: project.instructions ?? "",
    files: project.files ?? [],
  };
}

function cleanFiles(files: readonly ProjectFileDto[]): ProjectFileDto[] {
  return files
    .map((file) => ({ name: file.name.trim(), text: file.text }))
    .filter((file) => file.name)
    .slice(0, 50);
}

async function validateFolders(sources: string[]): Promise<string[]> {
  if (sources.length > 1) throw new Error("A project can have only one source folder.");
  const folders: string[] = [];
  for (const source of sources) {
    const folder = await realpath(resolve(source));
    if (!(await stat(folder)).isDirectory())
      throw new Error("A source folder must be a directory.");
    if (!folders.includes(folder)) folders.push(folder);
  }
  return folders;
}

// The agent reads AGENTS.md from the folder it works in, so project instructions and notes are
// written there in one marked block. A file the user already had keeps its own text: only the
// block Graft wrote is replaced, and removing the last instruction takes it out again.
const START = "<!-- graft:project:start -->";
const END = "<!-- graft:project:end -->";

export async function writeProjectContext(project: ProjectDto): Promise<void> {
  const folder = project.folders[0];
  if (!folder) return;
  const target = join(folder, "AGENTS.md");
  const existing = await readFile(target, "utf8").catch(() => "");
  const before = stripBlock(existing);
  const block = projectBlock(project);
  const next = block ? (before.trimEnd() ? before.trimEnd() + "\n\n" : "") + block + "\n" : before;
  if (next === existing) return;
  if (!next.trim()) {
    await rm(target, { force: true });
    return;
  }
  await writeFile(target, next, "utf8");
}

function stripBlock(text: string): string {
  const start = text.indexOf(START);
  if (start < 0) return text;
  const end = text.indexOf(END, start);
  if (end < 0) return text;
  return text.slice(0, start) + text.slice(end + END.length);
}

function projectBlock(project: ProjectDto): string {
  const lines: string[] = [];
  if (project.instructions.trim()) lines.push(project.instructions.trim());
  if (project.files.length) {
    lines.push("", "Project notes:");
    for (const file of project.files) lines.push(`- ${file.name}`);
  }
  if (!lines.length) return "";
  return `${START}\n# ${project.name}\n\n${lines.join("\n")}\n${END}\n`;
}
