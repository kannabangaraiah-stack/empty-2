import type { Project } from "./project";

/**
 * A draft is an instant copy of unsaved changes kept inside the browser.
 * If anything crashes before the project file is written, the draft brings the changes back.
 */
export interface Draft { project: Project; baseRevision: number; window: string }

const key = (id: string) => `my-editor-draft:${id}`;

export const drafts = {
  keep(draft: Draft) {
    try { localStorage.setItem(key(draft.project.id), JSON.stringify(draft)); } catch { /* Browser storage full or off: normal saving still works. */ }
  },
  find(id: string): Draft | null {
    try { return JSON.parse(localStorage.getItem(key(id)) ?? "null"); } catch { return null; }
  },
  /** With a window name, only removes that window's own draft. */
  remove(id: string, window?: string) {
    if (window && drafts.find(id)?.window !== window) return;
    try { localStorage.removeItem(key(id)); } catch { /* Nothing to remove. */ }
  },
};
