import {
  BookOpen, Check, Download, FilePlus2, FolderOpen, Frame, Gauge, ImagePlus, Pencil, Play, Redo2, Save, Undo2, X, type LucideIcon,
} from "lucide-react";
import { player } from "./player/player";
import { cleanName, MAX_NAME, totalFrames } from "./project";
import {
  closeProject, createProject, edit, getState, nameIsTaken, openProject, redo, save, saveAsNew, say, set, settleConflict, undo,
  type State,
} from "./store";

/**
 * Every single thing the editor can do is listed here, by name.
 * Buttons, keyboard shortcuts, menus and (later) the AI helper all call run("name").
 * To add a feature, add an entry here. Do not put editing logic inside buttons.
 */
interface Action {
  label: string;
  tip: string;
  icon: LucideIcon;
  /** Shown to the user. The first one is the main one. "Ctrl" also works as Cmd on a Mac. */
  shortcuts?: string[];
  /** Why the action cannot be used right now, or null if it can. */
  blocked?: (state: State) => string | null;
  run: (input?: string) => unknown;
}

const needsProject = (s: State) => (s.project ? null : "Create or open a project first.");
const arrives = (when: string) => ({ blocked: () => `Not working yet. Arrives in ${when}.`, run: () => {} });

const define = <Name extends string>(actions: Record<Name, Action>) => actions;

export const ACTIONS = define({
  "project.new": {
    label: "New", tip: "Start a new project.", icon: FilePlus2, shortcuts: ["Alt + N"],
    run: () => set({ dialog: "new" }),
  },
  "project.open": {
    label: "Open", tip: "Open a project you saved earlier.", icon: FolderOpen, shortcuts: ["Ctrl + O"],
    run: () => set({ dialog: "open" }),
  },
  "project.create": {
    label: "Create project", tip: "Make a new project with the given name.", icon: FilePlus2,
    run: (name = "") => createProject(name),
  },
  "project.openFolder": {
    label: "Open project", tip: "Open the project in the given folder.", icon: FolderOpen,
    run: (folder = "") => openProject(folder),
  },
  "project.save": {
    label: "Save", tip: "Save now. Changes also save by themselves.", icon: Save, shortcuts: ["Ctrl + S"],
    blocked: needsProject,
    run: async () => { if (await save()) say("Everything is saved."); },
  },
  "project.askRename": {
    label: "Rename", tip: "Change this project's name.", icon: Pencil, shortcuts: ["F2"],
    blocked: needsProject,
    run: () => set({ dialog: "rename" }),
  },
  "project.rename": {
    label: "Rename to", tip: "Change this project's name to the given one.", icon: Pencil,
    blocked: needsProject,
    run: async (input = "") => {
      const name = cleanName(input);
      if (!name) throw new Error(`Please type a name of 1 to ${MAX_NAME} characters.`);
      if (await nameIsTaken(name)) throw new Error(`You already have a project called ${name}. Please choose another name.`);
      edit((project) => (project.name === name ? project : { ...project, name }));
      say(`Renamed to ${name}.`);
    },
  },
  "project.keepMine": {
    label: "Keep this window's version", tip: "Save this window's version over the other one.", icon: Check,
    run: () => settleConflict("mine"),
  },
  "project.useOther": {
    label: "Use the other version", tip: "Drop this window's changes and show the other version.", icon: FolderOpen,
    run: () => settleConflict("other"),
  },
  "project.saveAsNew": {
    label: "Save as a new project", tip: "Make a new project folder with everything you see now.", icon: Save,
    blocked: needsProject,
    run: saveAsNew,
  },
  "project.close": {
    label: "Close project", tip: "Stop working on this project without saving the latest changes.", icon: X,
    blocked: needsProject,
    run: closeProject,
  },
  "edit.undo": {
    label: "Undo", tip: "Take back your last change.", icon: Undo2, shortcuts: ["Ctrl + Z"],
    blocked: (s) => (s.past.length ? null : "There is nothing to undo."),
    run: () => { undo(); say("Undone."); },
  },
  "edit.redo": {
    label: "Redo", tip: "Bring back the change you just undid.", icon: Redo2, shortcuts: ["Ctrl + Shift + Z", "Ctrl + Y"],
    blocked: (s) => (s.future.length ? null : "There is nothing to redo."),
    run: () => { redo(); say("Redone."); },
  },
  "view.safeZone": {
    label: "Safe zone", icon: Frame, shortcuts: ["G"],
    tip: "Show or hide a rough guide to the area that phone app buttons usually do not cover. It is never part of your video.",
    run: () => set({ safeZone: !getState().safeZone }),
  },
  "help.handbook": {
    label: "Handbook", tip: "Open the guide in a new tab.", icon: BookOpen, shortcuts: ["F1"],
    run: () => window.open("/handbook", "_blank", "noopener"),
  },
  "media.import": {
    label: "Import", tip: "Choose videos, photos or sounds from your laptop. Your originals are never changed.",
    icon: ImagePlus, shortcuts: ["Ctrl + I"], ...arrives("Round 1"),
  },
  "playback.toggle": { label: "Play", tip: "Play or pause the preview.", icon: Play, shortcuts: ["Space"],
    blocked: (s) => (totalFrames(s.project) ? null : "Add something to the timeline first."),
    run: () => (player.playing ? player.pause() : player.play()),
  },
  "view.quality": {
    label: "Quality: Full", tip: "Switch the preview between Full and Half. Half is smoother on a slower laptop.",
    icon: Gauge, ...arrives("Round 1"),
  },
  "project.export": {
    label: "Export", tip: "Make the finished video file.", icon: Download, shortcuts: ["Ctrl + E"], ...arrives("a later round"),
  },
});

export type ActionName = keyof typeof ACTIONS;
export const action = (name: ActionName): Action => ACTIONS[name];
export const shortcutFor = (name: ActionName) => action(name).shortcuts?.[0];

/** Runs an action. If it is blocked, tells the user why instead of silently doing nothing. */
export function run(name: ActionName, input?: string) {
  const reason = action(name).blocked?.(getState());
  return reason ? say(`${action(name).label}: ${reason}`) : action(name).run(input);
}

function matches(shortcut: string, e: KeyboardEvent) {
  const parts = shortcut.split(" + ");
  const key = parts.pop()!;
  const pressed = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  // On some keyboards Alt changes the letter that is typed, so look at the physical key.
  return (pressed === key || (e.altKey && e.code === `Key${key}`))
    && parts.includes("Ctrl") === (e.ctrlKey || e.metaKey)
    && parts.includes("Shift") === e.shiftKey
    && parts.includes("Alt") === e.altKey;
}

export function onShortcut(e: KeyboardEvent) {
  const name = (Object.keys(ACTIONS) as ActionName[]).find((n) => action(n).shortcuts?.some((s) => matches(s, e)));
  if (!name) return;
  const target = e.target as HTMLElement;
  const typing = target.matches("input, textarea");
  if (typing && name.startsWith("edit.")) return; // Ctrl + Z while typing undoes the typing.
  if (typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) return;
  if (e.key === " " && target.closest("button")) return; // Space presses the focused button.
  e.preventDefault(); // Otherwise the browser does its own thing, such as "save web page".
  if (!e.repeat && !getState().dialog && !getState().question) void run(name);
}
