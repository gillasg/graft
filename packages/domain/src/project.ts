export interface ProjectFile {
  name: string;
  text: string;
}

export interface ProjectRecord {
  projectId: string;
  name: string;
  folders: string[];
  /** Standing instructions every chat in this project follows. */
  instructions?: string;
  /** Notes and small files the project's chats can read. */
  files?: ProjectFile[];
  createdAt: string;
}
