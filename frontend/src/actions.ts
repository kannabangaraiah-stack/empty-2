import {
  ArrowDown, ArrowLeft, ArrowLeftFromLine, ArrowLeftToLine, ArrowRight, ArrowRightFromLine, ArrowRightToLine, ArrowUp, AudioLines, AudioWaveform, Blend, BookOpen,
  Check, ChevronLeft, ChevronRight, ChevronsDown, CirclePlus, ChevronsLeft, ChevronsRight, ClipboardPaste, Copy, CopyPlus, Download, EyeOff, FilePlus2, FoldHorizontal,
  FolderOpen, Frame, Gauge, Headphones, History, ImagePlus, Keyboard, ListPlus, Lock, Magnet, MapPin, Maximize2, Mic, MousePointerClick, Move,
  Pause, Pencil, Play, Redo2, Rewind, Save, Scissors, ScissorsLineDashed, Search, Settings as SettingsIcon, SkipBack, SkipForward,
  SlidersHorizontal, Trash2, Undo2, UnfoldHorizontal, Unlink, Volume1, Volume2, VolumeX, X, ZoomIn, ZoomOut, type LucideIcon,
} from "lucide-react";
import { api, type Settings } from "./api";
import { cancel, dismiss, evenOut, exportJob, importFiles, levelJob, startExport } from "./jobs";
import { levelAt } from "./mix";
import { voicesNow } from "./player/peaks";
import { player } from "./player/player";
import { cleanName, clipEnd, findMedia, FPS, isSound, MAX_NAME, timeText, totalFrames, type Fit, type Project } from "./project";
import { changeRecorder, closeRecorder, openRecorder, recorder, startRecording, stopRecording, useTake } from "./recorder";
import {
  closeProject, createProject, edit, getState, lastSession, nameIsTaken, openProject, redo, save, saveAsNew, say, set, settleConflict,
  undo, type State,
} from "./store";
import {
  addMarker, addMedia, changeClips, changeCrossfade, changeFade, changeSpeed, changeTrack, closeGap, copyClips, cuts, deleteAndClose, deleteClips,
  duplicateClips, findClip, moveClips, pasteClips, putPoint, Refusal, removePoints, splitClips, trimClip, withLinks, type Changed, type Clipboard,
} from "./timeline";

/**
 * Every single thing the editor can do is listed here, by name.
 * Buttons, keyboard shortcuts, menus and (later) the AI helper all call run("name").
 * To add a feature, add an entry here. Do not put editing logic inside buttons.
 */
interface Action {
  label: string;
  /** For a menu, when the word depends on the state, such as Mute and Unmute. */
  labelNow?: (state: State) => string;
  tip: string;
  icon: LucideIcon;
  /** Shown to the user. The first one is the main one. "Ctrl" also works as Cmd on a Mac. */
  shortcuts?: string[];
  /** Why the action cannot be used right now, or null if it can. */
  blocked?: (state: State) => string | null;
  // Each action checks its own input. Buttons, menus and the later AI helper pass plain data.
  run: (input?: any) => unknown;
  /** "editing": the shortcut works only while the timeline or the preview is focused. */
  area?: "editing";
  /** Holding the shortcut down keeps repeating it. */
  repeats?: boolean;
}

const needsProject = (s: State) => (s.project ? null : "Create or open a project first.");
const needsClips = (s: State) => needsProject(s) ?? (totalFrames(s.project) ? null : "Add something to the timeline first.");
const needsSelection = (s: State) => needsProject(s) ?? (s.selection.length ? null : "Click a clip on the timeline first.");
/** Starting the video in the middle of a recording would spoil it. */
const canPlay = (s: State) => (recorder().phase === "recording" ? "You are recording. Press R to stop." : needsClips(s));
const stepping = { area: "editing", repeats: true, blocked: needsClips } as const;
const moving = { area: "editing", repeats: true, blocked: needsSelection } as const;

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
  "project.restore": {
    label: "Restore your last session", tip: "Open the project you used last, with any changes that had not been saved.", icon: History,
    blocked: () => (lastSession() ? null : "There is no earlier session yet."),
    run: () => openProject(lastSession()!.folder),
  },
  "project.save": {
    label: "Save", tip: "Save now. Changes also save by themselves.", icon: Save, shortcuts: ["Ctrl + S"], area: "editing",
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
    label: "Undo", tip: "Take back your last change.", icon: Undo2, shortcuts: ["Ctrl + Z"], area: "editing",
    blocked: (s) => (s.past.length ? null : "There is nothing to undo."),
    run: () => { undo(); say("Undone."); },
  },
  "edit.redo": {
    label: "Redo", tip: "Bring back the change you just undid.", icon: Redo2, shortcuts: ["Ctrl + Shift + Z", "Ctrl + Y"], area: "editing",
    blocked: (s) => (s.future.length ? null : "There is nothing to redo."),
    run: () => { redo(); say("Redone."); },
  },
  "view.safeZone": {
    label: "Safe zone", icon: Frame, shortcuts: ["G"], area: "editing",
    tip: "Show or hide a rough guide to the area that phone app buttons usually do not cover. It is never part of your video.",
    run: () => set({ safeZone: !getState().safeZone }),
  },
  "view.quality": {
    label: "Quality", tip: "Switch the preview between Full and Half. Half is smoother on a slower laptop. Your export is always full quality.",
    icon: Gauge,
    run: () => set({ quality: getState().quality === "full" ? "half" : "full" }),
  },
  "view.settings": {
    label: "Settings", tip: "Change the size of the editor, reduce movement, and choose where exports go.", icon: SettingsIcon,
    run: () => set({ dialog: "settings" }),
  },
  "view.shortcuts": {
    label: "Shortcuts", tip: "See every keyboard shortcut.", icon: Keyboard, shortcuts: ["Shift + F1"],
    run: () => set({ dialog: "shortcuts" }),
  },
  "help.handbook": {
    label: "Handbook", tip: "Open the guide in a new tab.", icon: BookOpen, shortcuts: ["F1"],
    run: () => window.open("/handbook", "_blank", "noopener"),
  },

  // ---- Files ----
  "media.import": {
    label: "Import", tip: "Choose videos, photos or sounds from your laptop. Your originals are never changed.",
    icon: ImagePlus, shortcuts: ["Ctrl + I"], blocked: needsProject,
    run: () => importFiles(),
  },
  "media.addToTimeline": {
    label: "Add", tip: "Put this on the timeline at the playhead. If that spot is taken, it goes after the last clip.", icon: ListPlus,
    blocked: needsProject,
    run: ({ id, track = null, frame = player.frame }: { id: string; track?: string | null; frame?: number }) =>
      {
        apply((p) => addMedia(p, id, track, frame));
        // It may have landed on a track that is out of view.
        const added = getState().selection[0];
        requestAnimationFrame(() => document.querySelector(`[data-clip="${added}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
      },
  },
  "media.find": {
    label: "Find file", tip: "Show the editor where this file is now, if you moved or renamed it.", icon: Search, blocked: needsProject,
    run: ({ id }: { id: string }) => importFiles(id),
  },
  "media.remove": {
    label: "Remove from Library", tip: "Take this file out of the project. The original stays on your laptop.", icon: Trash2, blocked: needsProject,
    run: ({ id }: { id: string }) => {
      const project = getState().project!;
      if (project.tracks.some((t) => t.clips.some((c) => c.mediaId === id)))
        throw new Refusal("This file is used on the timeline. Delete its clips first.");
      const name = findMedia(project, id)?.name;
      edit((p) => ({ ...p, media: p.media.filter((m) => m.id !== id) }));
      say(`Removed ${name} from the Library. Your original is untouched.`);
    },
  },
  "job.cancel": { label: "Cancel", tip: "Stop this.", icon: X, run: ({ id }: { id: string }) => cancel(id) },
  "job.dismiss": { label: "Close", tip: "Hide this message.", icon: X, run: ({ id }: { id: string }) => dismiss(id) },

  // ---- Playing ----
  "playback.toggle": {
    label: "Play", tip: "Play or pause.", icon: Play, shortcuts: ["Space"], area: "editing", blocked: canPlay,
    run: () => (player.playing ? player.pause() : player.play()),
  },
  "playback.back": {
    label: "Play backwards", tip: "Play backwards, without sound.", icon: Rewind, shortcuts: ["J"], area: "editing", blocked: canPlay,
    run: () => player.play(-1),
  },
  "playback.pause": { label: "Pause", tip: "Pause.", icon: Pause, shortcuts: ["K"], area: "editing", run: () => player.pause() },
  "playback.forward": {
    label: "Play forwards", tip: "Play forwards.", icon: Play, shortcuts: ["L"], area: "editing", blocked: canPlay, run: () => player.play(1),
  },
  "playback.previousFrame": { label: "-1 frame", tip: "Go back one frame.", icon: ChevronLeft, shortcuts: ["Left"], ...stepping, run: () => step(-1) },
  "playback.nextFrame": { label: "+1 frame", tip: "Go forward one frame.", icon: ChevronRight, shortcuts: ["Right"], ...stepping, run: () => step(1) },
  "playback.secondBack": { label: "Back 1 second", tip: "Go back one second.", icon: ChevronsLeft, shortcuts: ["Shift + Left"], ...stepping, run: () => step(-FPS) },
  "playback.secondForward": { label: "Forward 1 second", tip: "Go forward one second.", icon: ChevronsRight, shortcuts: ["Shift + Right"], ...stepping, run: () => step(FPS) },
  "playback.start": { label: "Start", tip: "Jump to the beginning.", icon: SkipBack, shortcuts: ["Home"], area: "editing", run: () => player.seek(0) },
  "playback.end": { label: "End", tip: "Jump to the end.", icon: SkipForward, shortcuts: ["End"], area: "editing", run: () => player.seek(Infinity) },
  "playback.previousCut": {
    label: "Prev cut", tip: "Jump to the previous cut, where a clip starts or ends.", icon: ArrowLeftToLine, shortcuts: ["Up"], ...stepping,
    run: () => player.seek(cuts(getState().project!).findLast((f) => f < player.frame) ?? 0),
  },
  "playback.nextCut": {
    label: "Next cut", tip: "Jump to the next cut, where a clip starts or ends.", icon: ArrowRightToLine, shortcuts: ["Down"], ...stepping,
    run: () => player.seek(cuts(getState().project!).find((f) => f > player.frame) ?? Infinity),
  },

  // ---- Editing clips. Each works on the selected clips unless told which ones. ----
  "clip.select": {
    label: "Select", tip: "Select these clips.", icon: MousePointerClick, blocked: needsProject,
    run: ({ ids }: { ids: string[] }) => set({ selection: ids, track: null, gap: null, point: null, marker: null }),
  },
  "clip.selectAll": {
    label: "Select all", tip: "Select every clip on the timeline.", icon: MousePointerClick, shortcuts: ["Ctrl + A"], area: "editing", blocked: needsClips,
    run: () => set({ selection: getState().project!.tracks.flatMap((t) => t.clips.map((c) => c.id)), track: null, gap: null, point: null, marker: null }),
  },
  "clip.previous": { label: "Select previous clip", tip: "Select the clip before this one.", icon: ChevronLeft, shortcuts: [","], area: "editing", repeats: true, blocked: needsClips, run: () => selectNext(-1) },
  "clip.next": { label: "Select next clip", tip: "Select the clip after this one.", icon: ChevronRight, shortcuts: ["."], area: "editing", repeats: true, blocked: needsClips, run: () => selectNext(1) },
  "clip.split": {
    label: "Split", tip: "Cut clips in two at the playhead.", icon: Scissors, shortcuts: ["S"], area: "editing", blocked: needsClips,
    run: () => apply((p) => splitClips(p, getState().selection, player.frame), "Split."),
  },
  "clip.delete": {
    label: "Delete", tip: "Delete what is selected, and leave a gap.", icon: Trash2, shortcuts: ["Delete", "Backspace"], area: "editing",
    blocked: (s) => (s.marker || s.gap ? null : needsSelection(s)),
    run: (): unknown => getState().point ? run("point.delete", { id: getState().point!.clip, at: getState().point!.at }) : getState().gap ? run("gap.close") : (getState().marker ? run("marker.delete") : apply((p) => deleteClips(p, getState().selection), "Deleted. Undo brings it back.")),
  },
  "point.select": {
    label: "Choose point", tip: "Choose a volume point. Delete then removes the point and not the clip.", icon: Move, blocked: needsProject,
    run: (point: { clip: string; at: number }) => set({ point }),
  },
  "clip.deleteAndClose": {
    label: "Delete + close gap", tip: "Delete what is selected, and pull later clips back to close the gap.", icon: FoldHorizontal,
    shortcuts: ["Shift + Delete", "Shift + Backspace"], area: "editing",
    blocked: (s) => (s.gap ? null : needsSelection(s)),
    run: (): unknown => (getState().gap ? run("gap.close") : apply((p) => deleteAndClose(p, getState().selection), "Deleted, and closed the gap.")),
  },
  "gap.close": {
    label: "Close this gap", tip: "Pull later clips on this track back to close the empty space.", icon: FoldHorizontal,
    blocked: (s) => (s.gap ? null : "Click an empty space between clips first."),
    run: () => { const { track, frame } = getState().gap!; apply((p) => closeGap(p, track, frame), "Closed the gap."); },
  },
  "clip.copy": {
    label: "Copy", tip: "Copy the selected clips.", icon: Copy, shortcuts: ["Ctrl + C"], area: "editing", blocked: needsSelection,
    run: () => { clipboard = copyClips(getState().project!, getState().selection); say("Copied. Move the playhead, then paste."); },
  },
  "clip.cut": {
    label: "Cut out", tip: "Remove the selected clips so that you can paste them elsewhere.", icon: ScissorsLineDashed, shortcuts: ["Ctrl + X"], area: "editing", blocked: needsSelection,
    run: () => {
      const { project, selection } = getState();
      apply((p) => deleteClips(p, selection), "Cut out. Move the playhead, then paste.");
      clipboard = copyClips(project!, selection);
    },
  },
  "clip.paste": {
    label: "Paste", tip: "Put copied clips at the playhead, on the tracks they came from. If the spot is taken, the nearest free spot is used.",
    icon: ClipboardPaste, shortcuts: ["Ctrl + V"], area: "editing",
    blocked: (s) => needsProject(s) ?? (clipboard.length ? null : "Copy a clip first."),
    run: () => apply((p) => pasteClips(p, clipboard, player.frame), "Pasted."),
  },
  "clip.duplicate": {
    label: "Duplicate", tip: "Make a second copy after the selected clips.", icon: CopyPlus, shortcuts: ["Ctrl + D"], area: "editing", blocked: needsSelection,
    run: () => apply((p) => duplicateClips(p, getState().selection), "Duplicated."),
  },
  "clip.move": {
    label: "Move", tip: "Move clips by a number of frames and tracks.", icon: Move, blocked: needsProject,
    run: ({ ids = getState().selection, frames = 0, rows = 0 }: { ids?: string[]; frames?: number; rows?: number }) =>
      apply((p) => moveClips(p, ids, frames, rows)),
  },
  "clip.trim": {
    label: "Trim", tip: "Move one edge of a clip by a number of frames.", icon: UnfoldHorizontal, blocked: needsProject,
    run: ({ id, edge, frames }: { id: string; edge: "start" | "end"; frames: number }) => apply((p) => trimClip(p, id, edge, frames)),
  },
  "clip.nudgeLeft": { label: "Move left", tip: "Move the selected clips one frame earlier.", icon: ArrowLeft, shortcuts: ["Alt + Left"], ...moving, run: () => nudge(-1, 0) },
  "clip.nudgeRight": { label: "Move right", tip: "Move the selected clips one frame later.", icon: ArrowRight, shortcuts: ["Alt + Right"], ...moving, run: () => nudge(1, 0) },
  "clip.trackUp": { label: "Move up a track", tip: "Move the selected clips to the track above.", icon: ArrowUp, shortcuts: ["Alt + Up"], ...moving, run: () => nudge(0, -1) },
  "clip.trackDown": { label: "Move down a track", tip: "Move the selected clips to the track below.", icon: ArrowDown, shortcuts: ["Alt + Down"], ...moving, run: () => nudge(0, 1) },
  "clip.trimStart": {
    label: "Trim start", tip: "Cut off everything before the playhead in the selected clip.", icon: ArrowRightFromLine, shortcuts: ["["], area: "editing", blocked: needsSelection,
    run: () => trimToPlayhead("start"),
  },
  "clip.trimEnd": {
    label: "Trim end", tip: "Cut off everything after the playhead in the selected clip.", icon: ArrowLeftFromLine, shortcuts: ["]"], area: "editing", blocked: needsSelection,
    run: () => trimToPlayhead("end"),
  },
  "clip.fit": {
    label: "Fit in frame", tip: "Choose how a picture fills the tall frame.", icon: Frame, blocked: needsSelection,
    run: ({ fit }: { fit: Fit }) => {
      const { project, selection } = getState();
      const ids = selection.filter((id) => findClip(project!, id)?.track.kind === "video");
      edit((p) => changeClips(p, ids, { fit }));
    },
  },
  "clip.volume": {
    label: "Volume", tip: "How loud the selected sound is.", icon: Volume2, blocked: needsSelection,
    run: ({ volume }: { volume: number }) => {
      const ids = soundsOf(getState());
      edit((p) => changeClips(p, ids, { volume }), { merge: `volume ${ids}` });
    },
  },
  "clip.speed": {
    label: "Speed", tip: "Make the selected clips faster or slower, from 0.25x to 4x. Voices keep their natural pitch.", icon: Gauge, blocked: needsSelection,
    run: ({ speed, ids = getState().selection }: { speed: number; ids?: string[] }) => apply((p) => changeSpeed(p, ids, speed)),
  },
  "clip.normalSpeed": {
    label: "Normal speed", tip: "Put the speed back to 1x.", icon: Gauge, blocked: needsSelection,
    run: () => apply((p) => changeSpeed(p, getState().selection, 1)),
  },
  "clip.fade": {
    label: "Fade", tip: "Let a sound start or end softly.", icon: AudioLines, blocked: needsProject,
    run: ({ edge, frames, ids = soundsOf(getState()) }: { edge: "in" | "out"; frames: number; ids?: string[] }) =>
      edit((p) => changeFade(p, ids, edge, frames), { merge: `fade ${edge} ${ids}` }),
  },
  "clip.crossfade": {
    label: "Crossfade", tip: "Blend the end of one sound into the start of the next one.", icon: Blend, blocked: needsProject,
    run: ({ id, frames }: { id: string; frames: number }) =>
      apply((p) => changeCrossfade(p, id, frames), frames ? `Crossfade ${(frames / FPS).toFixed(1)} s.` : "Crossfade removed.", false),
  },
  "clip.even": {
    label: "Even voice level", icon: AudioWaveform,
    tip: "Make different recordings equally loud (about -16 LUFS). It changes each file as a whole: a quiet sentence inside it stays quieter than the rest. Press again to turn it off.",
    blocked: (s) => (levelJob(s.jobs) ? "Another measurement is still running." : needsProject(s)),
    run: ({ ids = soundsOf(getState()) }: { ids?: string[] } = {}) => {
      const project = getState().project!;
      if (!ids.length) throw new Refusal("Click a sound clip first.");
      if (!isEvened(project, ids)) { changeClips(project, ids, {}); return evenOut(ids); }
      edit((p) => changeClips(p, ids, { even: null }));
      say("Back to the recording's own level.");
    },
  },
  "point.add": {
    label: "Add point", tip: "Add a volume point at the playhead. Between points, the volume glides from one to the next.", icon: CirclePlus,
    blocked: (s) => needsSelection(s) ?? (soundsOf(s).length === 1 ? null : "Select one sound clip first."),
    run: ({ id = soundsOf(getState())[0], at }: { id?: string; at?: number } = {}) => {
      const { clip } = findClip(getState().project!, id)!;
      const where = at ?? player.frame - clip.start + clip.in;
      if (where < clip.in || where > clip.in + clip.length) throw new Refusal("Move the playhead over the selected clip first.");
      if (clip.points.some((p) => p.at === where)) throw new Refusal("There is already a volume point here.");
      const volume = levelAt(clip.points, where);
      edit((p) => putPoint(p, id, where, volume));
      say(`Volume point added at ${timeText(clip.start + where - clip.in, true)}. Drag it up or down, or use its slider on the right.`);
    },
  },
  "point.move": {
    label: "Move point", tip: "Change a volume point's place or volume.", icon: Move, blocked: needsProject,
    run: ({ id, from, at = from, volume }: { id: string; from: number; at?: number; volume: number }) =>
      edit((p) => putPoint(p, id, at, volume, from), { merge: `point ${id} ${from}` }),
  },
  "point.delete": {
    label: "Delete point", tip: "Remove this volume point.", icon: Trash2, blocked: needsProject,
    run: ({ id, at }: { id: string; at: number }) => { edit((p) => removePoints(p, id, at)); say("Volume point deleted."); },
  },
  "point.clear": {
    label: "Delete all points", tip: "Remove every volume point of this clip.", icon: Trash2, blocked: needsProject,
    run: ({ id }: { id: string }) => { edit((p) => removePoints(p, id)); say("All volume points of this clip are deleted."); },
  },
  "clip.toggleSound": {
    label: "Mute sound", labelNow: (s) => (soundIsOff(s) ? "Unmute sound" : "Mute sound"), tip: "Turn the sound of the selected clips off or on.", icon: VolumeX, blocked: (s) => needsSelection(s) ?? (soundsOf(s).length ? null : "This clip has no sound linked to it."),
    run: () => {
      const ids = soundsOf(getState());
      const muted = !soundIsOff(getState());
      edit((p) => changeClips(p, ids, { muted }));
      say(muted ? "Its sound is off." : "Its sound is on.");
    },
  },
  "clip.unlink": {
    label: "Unlink sound", tip: "Separate a video from its own sound, so that each can be moved alone.", icon: Unlink,
    blocked: (s) => needsSelection(s) ?? (s.selection.some((id) => findClip(s.project!, id)?.clip.link) ? null : "This clip is not linked to another."),
    run: () => {
      const { project, selection } = getState();
      const ids = withLinks(project!, selection);
      // Select only the picture, so that dragging it no longer takes the sound along.
      const pictures = ids.filter((id) => findClip(project!, id)!.track.kind === "video");
      edit((p) => changeClips(p, ids, { link: null }), { select: pictures.length ? pictures : ids });
      say("Unlinked. The video and its sound now move separately.");
    },
  },

  // ---- Tracks ----
  "track.select": {
    label: "Track settings", tip: "Show this track's volume and other controls on the right.", icon: SlidersHorizontal, blocked: needsProject,
    run: ({ id }: { id: string }) => set({ track: id, selection: [], gap: null, point: null, marker: null }),
  },
  "track.mute": { label: "Mute", tip: "Silence this whole track, or bring its sound back.", icon: VolumeX, blocked: needsProject, run: ({ id }: { id: string }) => toggleTrack(id, "muted") },
  "track.solo": { label: "Solo", tip: "Hear only this track and other solo tracks. This also applies to the export.", icon: Headphones, blocked: needsProject, run: ({ id }: { id: string }) => toggleTrack(id, "solo") },
  "track.hide": { label: "Hide", tip: "Hide this track's pictures, or show them again. Hidden tracks are left out of the export.", icon: EyeOff, blocked: needsProject, run: ({ id }: { id: string }) => toggleTrack(id, "hidden") },
  "track.lock": { label: "Lock", tip: "Protect this track's clips from changes, or allow changes again.", icon: Lock, blocked: needsProject, run: ({ id }: { id: string }) => toggleTrack(id, "locked") },
  "track.volume": {
    label: "Track volume", tip: "How loud this whole track is.", icon: Volume2, blocked: needsProject,
    run: ({ id, volume }: { id: string; volume: number }) => edit((p) => changeTrack(p, id, { volume }), { merge: `track volume ${id}` }),
  },

  "track.duck": {
    label: "Lower under voice", tip: "When someone speaks on a Voice track, this track becomes quieter by itself, and comes back afterwards.", icon: ChevronsDown, blocked: needsProject,
    run: ({ id }: { id: string }) => {
      const track = getState().project!.tracks.find((t) => t.id === id)!;
      edit((p) => changeTrack(p, id, { duck: !track.duck }));
      if (track.duck) return say(`${track.name} no longer gets quieter under voices.`);
      // The voices may still have to be loaded, so ask again in a moment.
      setTimeout(() => {
        const { project } = getState();
        if (!project?.tracks.find((t) => t.id === id)?.duck) return;
        if (voicesNow(project).length) say(`${track.name} now gets quieter while someone speaks on a Voice track.`);
        else say("Switched on, but nobody speaks on a Voice track yet. Drag your voice from its Audio track up to a Voice track.", true);
      }, 300);
    },
  },
  "track.duckAmount": {
    label: "How much lower", tip: "How much quieter this track gets under a voice.", icon: ChevronsDown, blocked: needsProject,
    run: ({ id, amount }: { id: string; amount: number }) => edit((p) => changeTrack(p, id, { duckAmount: amount }), { merge: `duck ${id}` }),
  },
  "sound.turnDown": {
    label: "Turn down", tip: "Lower all sound tracks by the same amount, just enough to be safe. The balance between them stays.", icon: Volume1, blocked: needsClips,
    run: ({ loudest = player.loudest, job }: { loudest?: number; job?: string } = {}) => {
      if (loudest <= 0.9) throw new Refusal("The sound is not too loud.");
      edit((p) => p.tracks.filter(isSound).reduce((next, t) => changeTrack(next, t.id, { volume: Math.floor((t.volume * 89) / loudest) / 100 }), p));
      player.forgetLoudest();
      if (job) void dismiss(job);
      say(`All sound tracks now play at ${Math.round(89 / loudest)}% of their volume before. Play again to check.`);
    },
  },

  // ---- Recording your voice ----
  "voice.record": {
    label: "Record voice", tip: "Record your voice with a microphone. The recording goes on a Voice track at the playhead.", icon: Mic, shortcuts: ["R"], area: "editing", blocked: needsProject,
    run: () => {
      const { phase } = recorder();
      return phase === "off" || phase === "problem" ? openRecorder() : phase === "ready" ? startRecording() : phase === "recording" ? stopRecording()
        : phase === "review" ? say("You have a recording to listen to. Choose Use this recording, Record again or Throw away.") : undefined;
    },
  },
  "voice.use": { label: "Use this recording", tip: "Save it in your project and put it on a Voice track.", icon: Check, run: useTake },
  "voice.again": { label: "Record again", tip: "Throw this recording away and make a new one.", icon: Mic, run: () => openRecorder() },
  "voice.close": { label: "Close", tip: "Turn the microphone off. A recording that you did not use is thrown away.", icon: X, run: () => { closeRecorder(); say("The microphone is off."); } },
  "voice.microphone": { label: "Microphone", tip: "Choose which microphone to use.", icon: Mic, run: ({ id }: { id: string }) => openRecorder(id) },
  "voice.options": { label: "Recording options", tip: "Change how the recording is made.", icon: SettingsIcon, run: changeRecorder },

  // ---- Timeline ----
  "timeline.snapping": {
    label: "Snapping", tip: "When on, dragged clips jump to nearby clip edges, markers and the playhead.", icon: Magnet, shortcuts: ["N"], area: "editing",
    run: () => { set({ snapping: !getState().snapping }); say(`Snapping is ${getState().snapping ? "on" : "off"}.`); },
  },
  "timeline.zoomIn": { label: "Zoom in", tip: "Show less time, in more detail.", icon: ZoomIn, shortcuts: ["="], area: "editing", repeats: true, run: () => zoomTo(getState().zoom * 1.4) },
  "timeline.zoomOut": { label: "Zoom out", tip: "Show more time at once.", icon: ZoomOut, shortcuts: ["-"], area: "editing", repeats: true, run: () => zoomTo(getState().zoom / 1.4) },
  "timeline.fit": {
    label: "Fit", tip: "Show the whole video on the timeline.", icon: Maximize2, shortcuts: ["\\"], area: "editing", blocked: needsClips,
    run: () => zoomTo((timelineView.width - 40) / totalFrames(getState().project)),
  },
  "marker.add": {
    label: "Marker", tip: "Mark this moment. You can add a note on the right.", icon: MapPin, shortcuts: ["M"], area: "editing", blocked: needsProject,
    run: () => {
      let id = "";
      edit((p) => { const added = addMarker(p, player.frame); id = added.id; return added.project; });
      set({ marker: id, selection: [], gap: null, point: null, track: null });
      say(`Marker at ${timeText(player.frame)}. Add a note on the right.`);
    },
  },
  "marker.select": {
    label: "Go to marker", tip: "Go to this marker and show its note.", icon: MapPin, blocked: needsProject,
    run: ({ id }: { id: string }) => {
      player.seek(getState().project!.markers.find((m) => m.id === id)!.frame);
      set({ marker: id, selection: [], gap: null, point: null, track: null });
    },
  },
  "marker.note": {
    label: "Marker note", tip: "Write a note for this marker.", icon: MapPin, blocked: needsProject,
    run: ({ id, note }: { id: string; note: string }) =>
      edit((p) => ({ ...p, markers: p.markers.map((m) => (m.id === id ? { ...m, note } : m)) }), { merge: `note ${id}` }),
  },
  "marker.delete": {
    label: "Delete marker", tip: "Remove this marker and its note.", icon: Trash2, blocked: (s) => (s.marker ? null : "Click a marker first."),
    run: () => { const id = getState().marker; edit((p) => ({ ...p, markers: p.markers.filter((m) => m.id !== id) })); say("Marker deleted."); },
  },

  // ---- Export and settings ----
  "project.export": {
    label: "Export", tip: "Make the finished video from your original files: 1080 x 1920, 30 frames a second, MP4.", icon: Download, shortcuts: ["Ctrl + E"], area: "editing",
    blocked: (s) => needsClips(s) ?? (["waiting", "working"].includes(exportJob(s.jobs)?.state ?? "") ? "An export is already running." : null),
    run: startExport,
  },
  "export.show": { label: "Open folder", tip: "Show the finished video in its folder.", icon: FolderOpen, run: ({ id }: { id: string }) => api.showExport(id) },
  "settings.change": { label: "Change a setting", tip: "Change a setting.", icon: SettingsIcon,
    run: async (change: Partial<Settings>) => {
      const before = getState().settings;
      set({ settings: { ...before, ...change } }); // Shown at once, and put back if it cannot be saved.
      try { set({ settings: await api.changeSettings(change) }); } catch (error) { set({ settings: before }); throw error; }
    },
  },
  "settings.pickExportFolder": {
    label: "Choose folder", tip: "Choose where finished videos are saved.", icon: FolderOpen,
    run: async () => {
      const [folder] = await api.pick("folder", "Where should finished videos go?");
      if (folder) set({ settings: await api.changeSettings({ exportFolder: folder }) });
    },
  },
});

// ---- Helpers for the actions above ----

let clipboard: Clipboard = [];

/** Runs an editing rule as one undoable step. */
function apply(rule: (project: Project) => Changed, done?: string, choose = true) {
  const { project } = getState();
  if (!project) return;
  const changed = rule(project);
  edit(() => changed.project, choose ? { select: changed.select } : {});
  const note = changed.note ?? done;
  if (note) say(note);
}

function step(frames: number) {
  if (player.playing) player.pause();
  player.seek(player.frame + frames);
}

const nudge = (frames: number, rows: number) => {
  const { selection } = getState();
  edit((p) => moveClips(p, selection, frames, rows).project, { merge: `nudge ${selection}` });
  const { clip, track } = findClip(getState().project!, selection[0])!;
  say(`Now on ${track.name}, at ${timeText(clip.start, true)}.`);
  showClip(selection[0]);
};

function trimToPlayhead(edge: "start" | "end") {
  const { selection } = getState();
  apply((project) => {
    let next = project;
    for (const id of selection) {
      const { clip } = findClip(next, id)!;
      if (player.frame > clip.start && player.frame < clipEnd(clip))
        next = trimClip(next, id, edge, player.frame - (edge === "start" ? clip.start : clipEnd(clip))).project;
    }
    if (next === project) throw new Refusal("Move the playhead over the selected clip first.");
    return { project: next, select: selection };
  }, "Trimmed.");
}

/** Steps through clips in time order, one linked pair at a time. */
function selectNext(direction: 1 | -1) {
  const { project, selection } = getState();
  const seen = new Set<string>();
  const order = project!.tracks.flatMap((t) => t.clips).sort((a, b) => a.start - b.start)
    .filter((c) => !c.link || (!seen.has(c.link) && seen.add(c.link)));
  const now = order.findIndex((c) => withLinks(project!, [c.id]).some((id) => selection.includes(id)));
  const next = order[now < 0 ? (direction === 1 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, now + direction))];
  set({ selection: withLinks(project!, [next.id]), track: null, gap: null, point: null, marker: null });
  say(`Selected ${findMedia(project!, next.mediaId)?.name}, at ${timeText(next.start)}.`);
  showClip(next.id);
}

/** Scrolls to a clip and gives it the keyboard, once it has been drawn. */
function showClip(id: string) {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-clip="${id}"]`)?.focus());
}

/** The sound clips that the selection controls: selected sounds, and the sound linked to a selected video. */
export const soundsOf = ({ project, selection }: State) =>
  project ? withLinks(project, selection).filter((id) => { const f = findClip(project, id); return f && isSound(f.track); }) : [];

/** True if all these sounds are at an even level already. */
export const isEvened = (project: Project, ids: string[]) => ids.length > 0 && ids.every((id) => findClip(project, id)?.clip.even);

/** True if all sounds of the selection are muted. */
export const soundIsOff = (s: State) => { const ids = soundsOf(s); return ids.length > 0 && ids.every((id) => findClip(s.project!, id)!.clip.muted); };

function toggleTrack(id: string, control: "muted" | "solo" | "hidden" | "locked") {
  const track = getState().project!.tracks.find((t) => t.id === id)!;
  edit((p) => changeTrack(p, id, { [control]: !track[control] }));
  const words = { muted: ["is muted", "is no longer muted"], solo: ["is solo", "is no longer solo"], hidden: ["is hidden", "is showing"], locked: ["is locked", "is unlocked"] };
  say(`${track.name} ${words[control][track[control] ? 1 : 0]}.`);
}

/** The timeline tells how wide its view is, for Fit. */
export const timelineView = { width: 800 };
const zoomTo = (zoom: number) => set({ zoom: Math.min(20, Math.max(0.02, zoom)) });

export type ActionName = keyof typeof ACTIONS;
export const action = (name: ActionName): Action => ACTIONS[name];
export const shortcutFor = (name: ActionName) => action(name).shortcuts?.[0];

/** Runs an action. If it cannot be done, tells the user why instead of silently doing nothing. */
export function run(name: ActionName, input?: unknown): unknown {
  const reason = action(name).blocked?.(getState());
  if (reason) return say(`${action(name).label}: ${reason}`);
  const explain = (error: unknown) => { if (error instanceof Refusal || !getState().dialog) say((error as Error).message, true); else throw error; };
  try {
    const result = action(name).run(input);
    return result instanceof Promise ? result.catch(explain) : result;
  } catch (error) {
    explain(error);
  }
}

const KEYS: Record<string, string> = { " ": "Space", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down" };

function matches(shortcut: string, e: KeyboardEvent) {
  const parts = shortcut.split(" + ");
  const key = parts.pop()!;
  const pressed = KEYS[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  // On some keyboards Alt changes the letter that is typed, so look at the physical key.
  return (pressed === key || (e.altKey && e.code === `Key${key}`))
    && parts.includes("Ctrl") === (e.ctrlKey || e.metaKey)
    && parts.includes("Shift") === e.shiftKey
    && parts.includes("Alt") === e.altKey;
}

export function onShortcut(e: KeyboardEvent) {
  const { dialog, question, menu } = getState();
  if (menu) return; // The menu handles its own keys.
  const name = (Object.keys(ACTIONS) as ActionName[]).find((n) => action(n).shortcuts?.some((s) => matches(s, e)));
  if (!name) return;
  const target = e.target as HTMLElement;
  // Editing shortcuts belong to the timeline and the preview. Elsewhere, the keys keep their usual meaning.
  if (action(name).area === "editing" && !target.closest?.(".timeline, .preview")) return;
  // Space presses the focused button, except on a clip, where it plays.
  if (e.key === " " && target.closest("button") && !target.closest(".clip")) return;
  e.preventDefault(); // Otherwise the browser does its own thing, such as "save web page".
  if ((!e.repeat || action(name).repeats) && !dialog && !question) void run(name);
}
