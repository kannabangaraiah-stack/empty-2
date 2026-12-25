import type { Media, Project } from "./project";

export interface OpenedProject { folder: string; project: Project & { revision: number; savedAt: string }; usedBackup: boolean }
export interface ProjectSummary { folder: string; name: string; savedAt: string; problem: string | null }
export interface MediaState { id: string; original: boolean; ready: boolean }
export interface Settings { uiSize: number; reduceMotion: boolean; exportFolder: string }
export interface Job {
  id: string; kind: "import" | "export" | "level"; folder: string; name: string;
  state: "waiting" | "working" | "done" | "failed" | "cancelled";
  progress: number; secondsLeft: number | null; message: string;
  /** A finished import gives a Media. A finished export gives the file, its name and size. */
  result: Partial<Media> & { file?: string; bytes?: number; tooLoudAt?: number | null; loudest?: number };
}
export interface Health { projectsFolder: string; ffmpeg: boolean }

/** status 0 means the server could not be reached at all. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const OFFLINE = "The editor's helper program is not running. Keep this page open and run start.bat again.";

async function call<T>(method: string, path: string, body?: unknown, patient = false): Promise<T> {
  let reply: Response;
  try {
    reply = await fetch(path, {
      method,
      headers: body ? { "Content-Type": body instanceof File ? "application/octet-stream" : "application/json" } : undefined,
      body: body instanceof File ? body : body ? JSON.stringify(body) : undefined,
      signal: patient ? undefined : AbortSignal.timeout(15000),
    });
  } catch {
    throw new ApiError(OFFLINE, 0);
  }
  const data = await reply.json().catch(() => null);
  if (!reply.ok) throw new ApiError(data?.message ?? "Something went wrong in the editor's helper program.", reply.status);
  return data as T;
}

const at = (folder: string) => `/api/projects/${encodeURIComponent(folder)}`;

export const api = {
  health: () => call<Health>("GET", "/api/health"),
  list: () => call<ProjectSummary[]>("GET", "/api/projects"),
  create: (name: string, allowSameName = false) => call<OpenedProject>("POST", "/api/projects", { name, allowSameName }),
  open: (folder: string) => call<OpenedProject>("GET", at(folder)),
  save: (folder: string, body: { project: Project; baseRevision: number; window: string; overwrite: boolean }) =>
    call<{ revision: number; savedAt: string }>("PUT", at(folder), body),
  /** Opens the computer's own file window, and waits for as long as the user needs. */
  pick: (what: "files" | "folder", title: string) => call<string[]>("POST", "/api/pick", { what, title }, true),
  import: (folder: string, paths: string[]) => call<Job[]>("POST", `${at(folder)}/import`, { paths }),
  upload: (folder: string, file: File) => call<Job>("POST", `${at(folder)}/upload?name=${encodeURIComponent(file.name)}`, file, true),
  files: (folder: string) => call<MediaState[]>("GET", `${at(folder)}/media`),
  prepare: (folder: string, mediaId: string) => call<Job>("POST", `${at(folder)}/media/${mediaId}/prepare`),
  preview: (folder: string, mediaId: string, name: string) => `${at(folder)}/preview/${mediaId}/${name}`,
  /** Measures how loud these files are, for "Even voice level". */
  even: (folder: string, media: string[]) => call<Job>("POST", `${at(folder)}/even`, { media }),
  jobs: (folder: string) => call<Job[]>("GET", `${at(folder)}/jobs`),
  export: (folder: string) => call<Job>("POST", `${at(folder)}/export`),
  cancel: (job: string) => call<null>("POST", `/api/jobs/${job}/cancel`),
  forget: (job: string) => call<null>("DELETE", `/api/jobs/${job}`),
  showExport: (job: string) => call<null>("POST", `/api/jobs/${job}/show`),
  settings: () => call<Settings>("GET", "/api/settings"),
  changeSettings: (change: Partial<Settings>) => call<Settings>("PUT", "/api/settings", change),
};
