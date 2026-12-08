import { useRef, type ReactElement } from "react";
import { ProjectFolderIcon } from "./project-folder-icon.js";
import type { useCreateProject } from "./use-create-project.js";
export function ProjectForm({
  state,
  onClose,
  editing,
}: {
  state: ReturnType<typeof useCreateProject>;
  onClose(): void;
  editing: boolean;
}): ReactElement {
  const { name, setName, busy, error, create } = state;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <label className="project-name">
        <ProjectFolderIcon />
        <input
          autoFocus
          aria-label="Project name"
          placeholder="Project name"
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="project-instructions">
        <span>Instructions for every chat here</span>
        <textarea
          aria-label="Project instructions"
          placeholder="How Graft should work in this project: tone, rules, what to avoid."
          rows={4}
          maxLength={20_000}
          value={state.instructions}
          onChange={(event) => state.setInstructions(event.currentTarget.value)}
        />
      </label>
      <h3>Source folder</h3>
      <ProjectFolders state={state} />
      <h3>Notes and files</h3>
      <ProjectFiles state={state} />
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={busy || !name.trim() || (editing && !state.folders.length)}>
          {busy ? "Please wait…" : editing ? "Save changes" : "Create project"}
        </button>
      </footer>
    </form>
  );
}

function ProjectFolders({ state }: { state: ReturnType<typeof useCreateProject> }): ReactElement {
  const { folders, setFolders, busy, addFolder } = state;
  return (
    <div className="project-source-folders">
      {folders.map((folder) => (
        <div className="project-source-row" key={folder}>
          <span title={folder}>{folder}</span>
          <button
            type="button"
            aria-label={"Remove " + folder}
            onClick={() => setFolders((current) => current.filter((item) => item !== folder))}
          >
            ×
          </button>
        </div>
      ))}
      <p>Add a folder on this computer</p>
      <button type="button" disabled={busy || folders.length >= 1} onClick={() => void addFolder()}>
        <ProjectFolderIcon /> {busy ? "Choosing folder…" : "Add"}
      </button>
    </div>
  );
}

/** Notes smaller than this are kept inline, so a project travels with its context. */
const NOTE_LIMIT_BYTES = 100_000;

function ProjectFiles({ state }: { state: ReturnType<typeof useCreateProject> }): ReactElement {
  const input = useRef<HTMLInputElement>(null);
  const pick = async (file: File | undefined): Promise<void> => {
    if (!file || file.size > NOTE_LIMIT_BYTES) return;
    state.addFile({ name: file.name, text: await file.text() });
    if (input.current) input.current.value = "";
  };
  return (
    <div className="project-files">
      <ul>
        {state.files.map((file) => (
          <li key={file.name}>
            <span title={file.name}>{file.name}</span>
            <span className="project-file-size">{formatBytes(file.text.length)}</span>
            <button
              type="button"
              aria-label={"Remove " + file.name}
              onClick={() => state.removeFile(file.name)}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => input.current?.click()}>
        Add a note or file
      </button>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        onChange={(event) => {
          for (const file of Array.from(event.currentTarget.files ?? [])) void pick(file);
        }}
      />
      <p>Kept with the project and read by every chat in it. Text files up to 100 KB.</p>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
}
