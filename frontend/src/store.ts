import { useSyncExternalStore } from "react";
import { api, ApiError, type Job, type MediaState, type OpenedProject, type Settings } from "./api";
import { drafts, markWindowOpen, type Draft } from "./drafts";
import type { Project } from "./project";
import { settle, withNewFields } from "./timeline";
import type { ActionName } from "./actions";

export type SaveState = "none" | "saved" | "unsaved" | "saving" | "failed" | "conflict" | "missing";

export interface MenuItem { name: ActionName; input?: unknown }

export interface State {
  folder: string | null;
  project: Project | null;
  past: Project[];
  future: Project[];
  save: SaveState;
  savedAt: string | null;
  /** A pop-up the user asked for. */
  dialog: "new" | "open" | "rename" | "settings" | "shortcuts" | null;
  /** Something the editor must ask. It waits its turn if a dialog is open, so typing is never lost. */
  question: "conflict" | "missing" | null;
  /** True while a dialog's work is running. The dialog cannot be closed halfway. */
  busy: boolean;
  safeZone: boolean;
  quality: "full" | "half";
  /** What the Clip settings panel is about: clips, or one track, or one marker. */
  selection: string[];
  track: string | null;
  /** An empty stretch between clips that was clicked: the track, and any frame inside it. */
  gap: { track: string; frame: number } | null;
  marker: string | null;
  /** A volume point that was clicked, so that Delete removes it and not the whole clip. */
  point: { clip: string; at: number } | null;
  snapping: boolean;
  /** Screen points per frame on the timeline. */
  zoom: number;
  menu: { x: number; y: number; title: string; items: MenuItem[] } | null;
  settings: Settings;
  /** Goes up each time a project is opened, even if it is the same one again. */
  visit: number;
  /** Imports and the export, as last reported by the helper program. */
  jobs: Job[];
  files: Record<string, MediaState>;
  /** The number makes a repeated message count as new, so screen readers say it again. */
  message: { text: string; problem: boolean; number: number } | null;
}

const AUTOSAVE_MS = 250;
const RETRY_MS = 3000;
const UNDO_STEPS = 200;
const OPEN_FOLDER = "my-editor-open-folder";
const LAST_SESSION = "my-editor-last-session";

/** Identifies this window to the server and in drafts. */
let thisWindow: string = crypto.randomUUID();
markWindowOpen(thisWindow);

const NO_PROJECT = {
  folder: null, project: null, past: [], future: [], save: "none", savedAt: null, dialog: null, question: null,
  selection: [], track: null, gap: null, point: null, marker: null, menu: null, jobs: [], files: {},
} satisfies Partial<State>;

let state: State = {
  ...NO_PROJECT, busy: false, safeZone: false, quality: "full", snapping: true, zoom: 4, message: null, visit: 0,
  settings: { uiSize: 100, reduceMotion: false, exportFolder: "" },
};
const listeners = new Set<() => void>();

export const getState = () => state;
export function set(change: Partial<State>) {
  state = { ...state, ...change };
  listeners.forEach((tell) => tell());
}
/** Tells other parts of the app, such as the player, that something changed. */
export const onChange = (tell: () => void) => { listeners.add(tell); };
export const useEditor = () =>
  useSyncExternalStore((tell) => (listeners.add(tell), () => listeners.delete(tell)), getState);

let messages = 0;
export const say = (text: string, problem = false) => set({ message: { text, problem, number: ++messages } });

/** The user must decide something before this project can be saved. */
const needsAnswer = () => state.save === "conflict" || state.save === "missing";

// ---- Changing the project, and undo ----

/** The only way the project ever changes. Every change can be undone and is saved automatically. */
function change(next: Partial<State> & { project: Project }) {
  const clips = new Set(next.project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const selection = (next.selection ?? state.selection).filter((id) => clips.has(id));
  const marker = next.project.markers.some((m) => m.id === (next.marker ?? state.marker)) ? next.marker ?? state.marker : null;
  set({ ...next, selection, marker, gap: null, point: null, message: null, save: needsAnswer() ? state.save : "unsaved" });
  keepDraft();
  if (!needsAnswer()) saveSoon(AUTOSAVE_MS);
}

let lastMerge = { key: "", at: 0 };

/** Changes with the same merge key, made quickly after each other, are undone together. For sliders and typing. */
export function edit(update: (project: Project) => Project, { select, marker, merge = "", keepRedo = false }: {
  select?: string[]; marker?: string; merge?: string;
  /** For a finished import: it happens by itself, so it must not cost the user their Redo steps. */
  keepRedo?: boolean;
} = {}) {
  if (!state.project) return;
  const project = settle(update(state.project));
  if (project === state.project) {
    if (select) set({ selection: select, track: null, gap: null, point: null, marker: null });
    return;
  }
  const together = merge && merge === lastMerge.key && Date.now() - lastMerge.at < 1500 && state.past.length > 0;
  lastMerge = { key: merge, at: Date.now() };
  change({
    project, future: keepRedo ? state.future.map(update) : [],
    past: together ? state.past : [...state.past, state.project].slice(-UNDO_STEPS),
    ...(select && { selection: select, track: null, gap: null, point: null, marker: null }), ...(marker && { marker, selection: [], track: null }),
  });
}

export function undo() {
  lastMerge.key = "";
  const project = state.past.at(-1);
  if (project && state.project) change({ project, past: state.past.slice(0, -1), future: [state.project, ...state.future] });
}

export function redo() {
  lastMerge.key = "";
  const [project, ...future] = state.future;
  if (project && state.project) change({ project, past: [...state.past, state.project], future });
}

// ---- Saving ----

let revision = 0; // The version number of the project file this window last read or wrote.
let timer: number | undefined;
let running: Promise<boolean> | null = null;

function keepDraft() {
  if (state.project && state.folder)
    drafts.keep({ project: state.project, folder: state.folder, baseRevision: revision, window: thisWindow, at: Date.now() });
}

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
    set({ question: "conflict" });
    return false;
  }
  while (state.project && state.folder && state.save !== "saved") {
    const { project, folder } = state;
    set({ save: "saving" });
    try {
      const done = await api.save(folder, { project, baseRevision: revision, window: thisWindow, overwrite });
      if (state.folder !== folder) return true;
      revision = done.revision;
      if (state.project === project) {
        drafts.remove(project.id, thisWindow);
        // A leftover "could not save" message would now be wrong.
        set({ save: "saved", savedAt: done.savedAt, message: state.message?.problem ? null : state.message });
      } else {
        keepDraft();
      }
    } catch (error) {
      if (state.folder !== folder) return true;
      const status = error instanceof ApiError ? error.status : 0;
      if (status === 409) {
        set({ save: "conflict", question: "conflict" });
      } else if (status === 404) {
        set({ save: "missing", question: "missing" });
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

/** The project that "Restore your last session" brings back. */
export function lastSession(): { folder: string; name: string } | null {
  try { return JSON.parse(localStorage.getItem(LAST_SESSION) ?? "null"); } catch { return null; }
}
function rememberSession(folder: string, name: string) {
  try {
    sessionStorage.setItem(OPEN_FOLDER, folder);
    localStorage.setItem(LAST_SESSION, JSON.stringify({ folder, name }));
  } catch { /* Only used to find the way back. */ }
}

async function show(opened: OpenedProject) {
  const { folder, project, usedBackup } = opened;
  const draft = await findDraft(opened);
  clearTimeout(timer);
  revision = project.revision;
  set({ ...NO_PROJECT, folder, project, save: "saved", savedAt: project.savedAt, message: null, visit: state.visit + 1 });
  rememberSession(folder, project.name);

  if (usedBackup) {
    // Saving straight away repairs the project file. The server keeps the damaged one next to it.
    set({ save: "unsaved" });
    saveSoon(0);
    say("The project file was damaged, so the most recent safety copy was opened.");
  }
  if (!draft) return;
  // Carry on as the window that made the draft. If the file was changed by anyone else, the server says so.
  if (draft.window !== thisWindow) markWindowOpen(thisWindow = draft.window);
  if (!usedBackup) revision = draft.baseRevision;
  change({ project: withNewFields(draft.project) }); // The draft may come from an older version of the editor.
  say("Brought back your last changes, which had not been saved.");
}

/** Copied folders share a project id, so a draft only counts here if its own folder is this one, or is gone. */
async function findDraft({ folder, project }: OpenedProject): Promise<Draft | undefined> {
  const left = await drafts.leftBehind(project.id);
  const own = left.find((draft) => draft.folder === folder);
  if (own || !left.length) return own;
  const folders = new Set((await api.list()).map((p) => p.folder));
  return left.find((draft) => !folders.has(draft.folder));
}

/** The recorder says here why the project must stay open: a recording that was not used yet would be lost. */
export const staying = { reason: (): string | null => null };
const refuseToLeave = () => { const reason = staying.reason(); if (reason) throw new Error(reason); };

/** Finish saving the current project before leaving it. */
async function leaveCurrent() {
  refuseToLeave();
  if (await save()) return;
  throw new Error(needsAnswer()
    ? "Your current project has a question to answer first. Close this box to see it."
    : "Your current project is not saved yet, so it was kept open.");
}

export async function createProject(name: string) {
  await leaveCurrent();
  await show(await api.create(name));
  say("Project created. Changes save automatically.");
}

export async function openProject(folder: string) {
  await leaveCurrent();
  await show(await api.open(folder));
  if (!state.message) say(`Opened ${state.project?.name}.`);
}

/** Leaves without saving. The draft stays, so the changes return if the project's folder turns up again. */
export function closeProject() {
  refuseToLeave();
  clearTimeout(timer);
  set({ ...NO_PROJECT, message: null });
  try { sessionStorage.removeItem(OPEN_FOLDER); } catch { /* Nothing to forget. */ }
}

export async function nameIsTaken(name: string): Promise<boolean> {
  const same = (other: string) => other.toLowerCase() === name.toLowerCase();
  try {
    return (await api.list()).some((p) => p.folder !== state.folder && same(p.name));
  } catch {
    return false; // The helper program is not running. Renaming still works, and saves later.
  }
}

/** Two windows changed the same project: keep this window's version, or take the other one. */
export async function settleConflict(keep: "mine" | "other") {
  if (keep === "mine") {
    set({ question: null });
    if (await save(true)) say("Saved this window's version.");
  } else if (state.project && state.folder) {
    const opened = await api.open(state.folder);
    drafts.remove(state.project.id, thisWindow);
    await show(opened);
    if (!state.message) say("Now showing the other window's version.");
  }
}

/** The project's folder is gone: put everything into a new one. Undo steps are kept. */
export async function saveAsNew() {
  if (!state.project) return;
  const old = state.project;
  const { folder, project } = await api.create(old.name, true);
  const move = (p: Project): Project => ({ ...p, id: project.id });
  drafts.remove(old.id, thisWindow);
  revision = project.revision;
  set({ folder, project: move(old), past: state.past.map(move), future: state.future.map(move), save: "unsaved", question: null, visit: state.visit + 1 });
  keepDraft();
  rememberSession(folder, old.name);
  if (await save()) say(`Saved in a new folder called ${folder}.`);
}

/** After a page refresh, or after the browser restores its tabs, carry on where the user was. */
export async function reopenAfterRefresh() {
  let folder: string | null = null;
  try { folder = sessionStorage.getItem(OPEN_FOLDER); } catch { /* Start with no project. */ }
  if (!folder) return;
  try {
    const opened = await api.open(folder);
    if (!state.project) await show(opened);
  } catch (error) {
    say((error as Error).message, true);
  }
}

window.addEventListener("beforeunload", (event) => {
  if (state.project && state.save !== "saved") event.preventDefault();
});
