import type { Project } from "./project";

export interface OpenedProject { folder: string; project: Project & { revision: number; savedAt: string }; usedBackup: boolean }
export interface ProjectSummary { folder: string; name: string; savedAt: string; problem: string | null }
export interface Health { projectsFolder: string; ffmpeg: boolean }

/** status 0 means the server could not be reached at all. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const OFFLINE = "The editor's helper program is not running. Keep this page open and run start.bat again.";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let reply: Response;
  try {
    reply = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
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
};
