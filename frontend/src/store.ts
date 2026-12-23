import { useSyncExternalStore } from "react";
import { api, ApiError, type OpenedProject } from "./api";
import { drafts } from "./drafts";
import type { Project } from "./project";

export type SaveState = "none" | "saved" | "unsaved" | "saving" | "failed" | "conflict";
export type DialogName = "new" | "open" | "rename" | "conflict";

export interface State {
  folder: string | null;
  project: Project | null;
  past: Project[];
  future: Project[];
  save: SaveState;
  savedAt: string | null;
  dialog: DialogName | null;
  safeZone: boolean;
  message: { text: string; problem: boolean } | null;
}

const AUTOSAVE_MS = 1000;
const RETRY_MS = 3000;
const UNDO_STEPS = 200;
const OPEN_FOLDER = "my-editor-open-folder";
const thisWindow = crypto.randomUUID();

let state: State = {
  folder: null, project: null, past: [], future: [], save: "none", savedAt: null,
  dialog: null, safeZone: false, message: null,
};
const listeners = new Set<() => void>();

export const getState = () => state;
export function set(change: Partial<State>) {
  state = { ...state, ...change };
  listeners.forEach((tell) => tell());
}
export const useEditor = () =>
  useSyncExternalStore((tell) => (listeners.add(tell), () => listeners.delete(tell)), getState);

export const say = (text: string, problem = false) => set({ message: { text, problem } });

// ---- Changing the project, and undo ----

/** The only way the project ever changes. Every change can be undone and is saved automatically. */
function change(next: Partial<State> & { project: Project }) {
  set({ ...next, message: null, save: state.save === "conflict" ? "conflict" : "unsaved" });
  drafts.keep({ project: next.project, baseRevision: revision, window: thisWindow });
  if (state.save !== "conflict") saveSoon(AUTOSAVE_MS);
}

export function edit(update: (project: Project) => Project) {
  if (!state.project) return;
  const project = update(state.project);
  if (project !== state.project) change({ project, past: [...state.past, state.project].slice(-UNDO_STEPS), future: [] });
}

export function undo() {
  const project = state.past.at(-1);
  if (project && state.project) change({ project, past: state.past.slice(0, -1), future: [state.project, ...state.future] });
}

export function redo() {
  const [project, ...future] = state.future;
  if (project && state.project) change({ project, past: [...state.past, state.project], future });
}

// ---- Saving ----

let revision = 0; // The version number of the project file this window last read or wrote.
let timer: number | undefined;
let running: Promise<boolean> | null = null;

function saveSoon(delay: number) {
  clearTimeout(timer);
  timer = window.setTimeout(() => void save(), delay);
}

/** Saves until nothing is left to save. Resolves to true if everything is safely in the project file. */
export function save(overwrite = false): Promise<boolean> {
  clearTimeout(timer);
  running ??= saveNow(overwrite).finally(() => { running = null; });
  return running;
}

async function saveNow(overwrite: boolean): Promise<boolean> {
  if (state.save === "conflict" && !overwrite) {
    set({ dialog: "conflict" });
    return false;
  }
  while (state.project && state.folder && state.save !== "saved") {
    const { project, folder } = state;
    set({ save: "saving" });
    try {
      const done = await api.save(folder, { project, baseRevision: revision, window: thisWindow, overwrite });
      revision = done.revision;
      if (state.project === project) {
        drafts.remove(project.id, thisWindow);
        // A leftover "could not save" message would now be wrong.
        set({ save: "saved", savedAt: done.savedAt, message: state.message?.problem ? null : state.message });
      } else {
        drafts.keep({ project: state.project, baseRevision: revision, window: thisWindow });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        set({ save: "conflict", dialog: "conflict" });
      } else {
        set({ save: "failed" });
        say(error instanceof Error ? error.message : String(error), true);
        saveSoon(RETRY_MS);
      }
      return false;
    }
  }
  return true;
}

// ---- Opening ----

function show({ folder, project, usedBackup }: OpenedProject) {
  const { revision: fileRevision, savedAt } = project;
  revision = fileRevision;
  set({ folder, project, past: [], future: [], save: "saved", savedAt, dialog: null, message: null });
  try { sessionStorage.setItem(OPEN_FOLDER, folder); } catch { /* Only used to reopen after a refresh. */ }

  if (usedBackup) {
    // Saving straight away repairs the project file. The server keeps the damaged one next to it.
    set({ save: "unsaved" });
    saveSoon(0);
    say("The project file was damaged, so the most recent safety copy was opened.");
  }

  const draft = drafts.find(project.id);
  if (!draft) return;
  revision = draft.baseRevision;
  if (draft.baseRevision === fileRevision || usedBackup) {
    revision = fileRevision;
    change({ project: draft.project });
    say("Brought back your last changes, which had not been saved.");
  } else {
    // Someone else saved since. saveNow asks the server, which knows if the two versions really differ.
    set({ project: draft.project, save: "unsaved" });
    void save();
  }
}

/** Finish saving the current project before leaving it. */
async function leaveCurrent() {
  if (!(await save())) throw new Error("Your current project is not saved yet, so it was kept open.");
}

export async function createProject(name: string) {
  await leaveCurrent();
  show(await api.create(name));
  say("Project created. Changes save automatically.");
}

export async function openProject(folder: string) {
  await leaveCurrent();
  show(await api.open(folder));
}

/** Two windows changed the same project: keep this window's version, or take the other one. */
export async function settleConflict(keep: "mine" | "other") {
  if (keep === "mine") {
    set({ dialog: null });
    if (await save(true)) say("Saved this window's version.");
  } else if (state.project && state.folder) {
    const opened = await api.open(state.folder);
    drafts.remove(state.project.id);
    show(opened);
    say("Now showing the other window's version.");
  }
}

/** After a page refresh, or after the browser restores its tabs, carry on where the user was. */
export async function reopenAfterRefresh() {
  let folder: string | null = null;
  try { folder = sessionStorage.getItem(OPEN_FOLDER); } catch { /* Start with no project. */ }
  if (!folder) return;
  try {
    show(await api.open(folder));
  } catch (error) {
    say((error as Error).message, true);
  }
}

window.addEventListener("beforeunload", (event) => {
  if (state.project && state.save !== "saved") event.preventDefault();
});
