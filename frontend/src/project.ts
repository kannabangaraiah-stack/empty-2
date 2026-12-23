/** The project file's shape. The server (backend/projects.py) checks the same shape when saving. */
export interface Project {
  id: string;
  name: string;
  tracks: { id: string; kind: "captions" | "video" | "voice" | "audio"; name: string; clips: unknown[] }[];
  // The server owns the other fields (version, dates, media). They are passed back untouched.
  [other: string]: unknown;
}

export const MAX_NAME = 80;

/** Same rule as the server: no extra spaces, 1 to 80 characters. Returns null if the name cannot be used. */
export function cleanName(name: string): string | null {
  const clean = name.trim().replace(/\s+/g, " ");
  return clean && [...clean].length <= MAX_NAME ? clean : null;
}
