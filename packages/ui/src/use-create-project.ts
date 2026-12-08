import { useState, type Dispatch, type SetStateAction } from "react";
import type { ProjectDto, ProjectFileDto } from "@graft/protocol";
import { requestProject } from "./project-requests.js";
export interface CreateProjectState {
  name: string;
  folders: string[];
  instructions: string;
  files: ProjectFileDto[];
  busy: boolean;
  error: string;
  setName: Dispatch<SetStateAction<string>>;
  setFolders: Dispatch<SetStateAction<string[]>>;
  setInstructions: Dispatch<SetStateAction<string>>;
  setFiles: Dispatch<SetStateAction<ProjectFileDto[]>>;
  addFolder(): Promise<void>;
  addFile(file: ProjectFileDto): void;
  removeFile(name: string): void;
  create(): Promise<void>;
}
export function useCreateProject(
  onCreated: (project: ProjectDto) => void,
  project?: ProjectDto,
): CreateProjectState {
  const [name, setName] = useState(project?.name ?? "");
  const [folders, setFolders] = useState<string[]>(project?.folders.slice(0, 1) ?? []);
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [files, setFiles] = useState<ProjectFileDto[]>(project?.files ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function addFolder(): Promise<void> {
    setBusy(true);
    setError("");
    try {
      const path = await pickFolder();
      if (path) setFolders([path]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not choose a folder.");
    } finally {
      setBusy(false);
    }
  }
  function addFile(file: ProjectFileDto): void {
    setFiles((current) =>
      [...current.filter((item) => item.name !== file.name), file].slice(0, 50),
    );
  }
  function removeFile(name: string): void {
    setFiles((current) => current.filter((item) => item.name !== name));
  }
  async function create(): Promise<void> {
    setBusy(true);
    setError("");
    try {
      const saved = await saveProject({ name, folders, instructions, files }, project);
      if (saved) onCreated(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the project.");
    } finally {
      setBusy(false);
    }
  }
  return {
    name,
    setName,
    folders,
    setFolders,
    instructions,
    setInstructions,
    files,
    setFiles,
    busy,
    error,
    addFolder,
    addFile,
    removeFile,
    create,
  };
}

async function pickFolder(): Promise<string | null | undefined> {
  const result = await requestProject("project.pick-folder");
  return result.path;
}

async function saveProject(
  input: {
    name: string;
    folders: string[];
    instructions: string;
    files: ProjectFileDto[];
  },
  project: ProjectDto | undefined,
): Promise<ProjectDto | undefined> {
  const result = await requestProject(project ? "project.update" : "project.create", {
    ...input,
    ...(project ? { projectId: project.projectId } : {}),
  });
  return result.project;
}
