import type { Project } from "./project";

/**
 * A draft is a copy of unsaved changes kept inside the browser, one per project and window.
 * If this window dies before the project file is written, the draft brings the changes back.
 */
export interface Draft { project: Project; folder: string; baseRevision: number; window: string; at: number }

const PREFIX = "my-editor-draft:";
const key = (id: string, window: string) => `${PREFIX}${id}:${window}`;

export const drafts = {
  keep(draft: Draft) {
    try { localStorage.setItem(key(draft.project.id, draft.window), JSON.stringify(draft)); } catch { /* Browser storage full or off: normal saving still works. */ }
  },
  /** Drafts of this project left behind by windows that no longer exist, newest first. */
  async leftBehind(id: string): Promise<Draft[]> {
    try {
      const open = new Set((await navigator.locks.query()).held?.map((lock) => lock.name));
      return Object.keys(localStorage)
        .filter((k) => k.startsWith(`${PREFIX}${id}:`))
        .map((k) => JSON.parse(localStorage.getItem(k)!) as Draft)
        .filter((draft) => !open.has(windowLock(draft.window)))
        .sort((a, b) => b.at - a.at);
    } catch { return []; }
  },
  remove(id: string, window: string) {
    try { localStorage.removeItem(key(id, window)); } catch { /* Nothing to remove. */ }
  },
};

const windowLock = (window: string) => `my-editor-window:${window}`;

/** The browser frees this lock when the window closes or crashes, so other windows can tell it is gone. */
export function markWindowOpen(window: string) {
  void navigator.locks.request(windowLock(window), () => new Promise(() => {}));
}
