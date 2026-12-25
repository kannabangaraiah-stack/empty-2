import { CircleAlert, CircleCheck, CircleDashed, LoaderCircle, MousePointerClick, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { run, shortcutFor } from "./actions";
import { recorder } from "./recorder";
import { api } from "./api";
import { ClipSettings } from "./ClipSettings";
import { Dialogs } from "./Dialogs";
import { importDropped } from "./jobs";
import { Library } from "./Library";
import { Menu } from "./Menu";
import { Meter } from "./Meter";
import { player, usePlayhead, usePlaying } from "./player/player";
import { findMedia, timeText, totalFrames } from "./project";
import { getState, lastSession, set, useEditor, type State } from "./store";
import { findClip } from "./timeline";
import { Timeline } from "./Timeline";
import { ToolButton } from "./ToolButton";

export function App() {
  const state = useEditor();
  const { project, settings } = state;

  useEffect(() => { document.title = project ? `${project.name} - my-editor` : "my-editor"; }, [project]);

  useEffect(() => {
    const page = document.documentElement;
    page.style.setProperty("--ui", String(settings.uiSize / 100));
    page.classList.toggle("still", settings.reduceMotion);
  }, [settings]);
  useEffect(() => keepFocus(), []);
  const dropping = useFileDrop();

  return (
    <div className="app">
      <header className="topbar">
        <h1>my-editor</h1>
        <ToolButton name="project.new" />
        <ToolButton name="project.open" />
        <ToolButton name="project.save" />
        <span className="project" title={project?.name}>{project?.name ?? "No project open"}</span>
        {project && <ToolButton name="project.askRename" />}
        <span className="spacer" />
        <SaveStatus state={state} />
        <ToolButton name="edit.undo" />
        <ToolButton name="edit.redo" />
        <ToolButton name="view.settings" />
        <ToolButton name="project.export" primary={totalFrames(project) > 0} />
      </header>

      <Library />
      <Preview />
      <ClipSettings />
      <Timeline />

      <StatusLine state={state} />
      <Dialogs />
      <aside aria-label="Menu"><Menu /></aside>
      {dropping && <div className="dropping"><p>{project ? "Drop files to copy them into this project" : "Create or open a project first"}</p></div>}
    </div>
  );
}

function Preview() {
  const { project, safeZone, quality } = useEditor();
  const playing = usePlaying();
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = quality === "full" ? 1 : 0.5;
  useEffect(() => { player.setCanvas(canvas.current); return () => player.setCanvas(null); }, [size]);
  return (
    <main className="panel preview" tabIndex={-1} aria-labelledby="preview-title">
      <div className="preview-tools">
        <h2 id="preview-title">Preview</h2>
        <Meter />
        <ToolButton name="view.safeZone" pressed={safeZone} />
        <ToolButton name="view.quality" label={`Quality: ${quality === "full" ? "Full" : "Half"}`} />
      </div>
      <div className="preview-body">
        <div className="stage">
          <div className="phone">
            <canvas ref={canvas} width={1080 * size} height={1920 * size} aria-label="Preview of your video" role="img" />
            {!totalFrames(project) && <span className="phone-empty">Your video will show here</span>}
            {safeZone && <div className="safe"><span>Keep words and faces inside</span></div>}
          </div>
          {!project && <Welcome />}
        </div>
        <div className="controls">
          <ToolButton name="playback.start" />
          <ToolButton name="playback.previousCut" />
          <ToolButton name="playback.previousFrame" />
          <ToolButton name="playback.toggle" label={playing ? "Pause" : "Play"} icon={playing ? Pause : Play} />
          <ToolButton name="playback.nextFrame" />
          <ToolButton name="playback.nextCut" />
          <ToolButton name="playback.end" />
          <Time total={totalFrames(project)} />
        </div>
      </div>
    </main>
  );
}

function Time({ total }: { total: number }) {
  return (
    <span className="time" title="Minutes : seconds : frames">
      <span className="sr">Current time </span>{timeText(usePlayhead(), true)}<span aria-hidden> / </span><span className="sr"> of total time </span>{timeText(total, true)}
    </span>
  );
}

/** Clicking an empty area, or a button that then disappears, must not leave the keyboard with nowhere to go. */
function keepFocus() {
  const look = (e: Event) => {
    const { project, dialog, question, menu } = getState();
    const now = document.activeElement;
    // After a mouse click on a button or slider the timeline gets the keyboard back. So Space plays, instead of pressing
    // the same button again. Pressing a button with the keyboard has detail 0, and leaves the keyboard where it is.
    const pressed = e instanceof MouseEvent && e.detail > 0
      && now?.matches("button:not([role=tab]), input[type=range], input[type=radio]") && !now.closest(".timeline");
    if (!project || dialog || question || menu || !document.hasFocus() || !(now === document.body || pressed)) return;
    // A button in a side panel that disappeared after a key press: go to what is nearest, not all the way back to the timeline.
    const mouse = e instanceof MouseEvent && e.detail > 0;
    const near = !mouse && !pressed && around.find((el) => el.isConnected)?.querySelector<HTMLElement>("button, input:not([disabled]), select");
    if (near) near.focus();
    else
      document.querySelector<HTMLElement>(".tracks")?.focus({ preventScroll: true });
  };
  let around: Element[] = [];
  const remember = () => {
    around = [];
    for (let el = document.activeElement?.closest(".settings, .meter") && document.activeElement?.parentElement; el; el = el.parentElement) {
      if (el.matches(".buttons, .field, fieldset, .card, .fields, .meter")) around.push(el);
      if (el.matches(".settings, .meter")) break;
    }
  };
  // At once after a click, so that a quick key press already goes to the right place. Again after the screen has changed.
  const check = (e: Event) => { if (e.type === "click") look(e); setTimeout(() => look(e)); };
  // Esc lets go of whatever is selected.
  const escape = (e: globalThis.KeyboardEvent) => {
    if (e.key === "Escape" && recorder().phase === "recording" && !getState().dialog && !getState().menu) return void run("voice.record");
    const { dialog, question, menu, selection, track, marker, gap } = getState();
    if (e.key === "Escape" && !dialog && !question && !menu && (selection.length || track || marker || gap)) set({ selection: [], track: null, gap: null, point: null, marker: null });
  };
  document.addEventListener("focusin", remember);
  document.addEventListener("focusout", check);
  document.addEventListener("click", check);
  window.addEventListener("keydown", escape);
  return () => {
    document.removeEventListener("focusin", remember);
    document.removeEventListener("focusout", check);
    document.removeEventListener("click", check);
    window.removeEventListener("keydown", escape);
  };
}

/** Files dragged in from outside the browser may be dropped anywhere on the page. */
function useFileDrop() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const isFile = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const move = (e: DragEvent) => { if (isFile(e)) { e.preventDefault(); setOver(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); };
    const drop = (e: DragEvent) => {
      setOver(false);
      if (!isFile(e)) return;
      e.preventDefault(); // Otherwise the browser leaves the editor to show the file.
      if (!getState().dialog && !getState().question) void importDropped([...e.dataTransfer!.files]);
    };
    window.addEventListener("dragover", move);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", move);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return over;
}

function Welcome() {
  const last = lastSession();
  const [noFfmpeg, setNoFfmpeg] = useState(false);
  useEffect(() => { api.health().then((h) => setNoFfmpeg(!h.ffmpeg), () => {}); }, []);
  return (
    <div className="welcome">
      <h3>Start here</h3>
      <p>A project keeps your editing steps. Your original videos are never changed.</p>
      <div className="welcome-buttons">
        <ToolButton name="project.new" primary />
        <ToolButton name="project.open" />
      </div>
      {last && <><ToolButton name="project.restore" /><p className="hint">Last time: {last.name}</p></>}
      {noFfmpeg && (
        <p className="hint">FFmpeg, the free video tool, was not found. Importing and exporting need it. The Handbook shows how to install it.</p>
      )}
    </div>
  );
}

function SaveStatus({ state: { save, savedAt } }: { state: State }) {
  const time = savedAt && new Date(savedAt).toLocaleTimeString(undefined, { timeStyle: "short" });
  const [Icon, text] = ({
    none: [CircleDashed, "Nothing to save yet"],
    unsaved: [CircleDashed, "Not saved yet"],
    saving: [LoaderCircle, "Saving"],
    saved: [CircleCheck, `Saved ${time}`],
    failed: [CircleAlert, "Not saved, trying again"],
    conflict: [CircleAlert, "Not saved: two versions"],
    missing: [CircleAlert, "Not saved: folder missing"],
  } as const)[save];
  return <span className={`save ${save}`} data-testid="save-status"><Icon size={16} aria-hidden /> {text}</span>;
}

function StatusLine({ state }: { state: State }) {
  const { message } = state;
  return (
    <footer className="status">
      <MousePointerClick size={16} aria-hidden />
      <span className="chosen" title={selected(state)}>Selected: {selected(state)}</span>
      <span>{next(state)}</span>
      <span role="status" className={"message" + (message?.problem ? " problem" : "")}>
        <span key={message?.number}>{message?.text}</span>
      </span>
      <ToolButton name="view.shortcuts" />
      <ToolButton name="help.handbook" />
    </footer>
  );
}

function selected({ project, selection, track, marker, gap }: State): string {
  if (!project) return "nothing";
  const clips = selection.map((id) => findClip(project, id)?.clip).filter((c) => c !== undefined);
  const items = new Set(clips.map((c) => c.link ?? c.id)).size;
  if (items === 1) return findMedia(project, clips[0].mediaId)?.name ?? "a clip";
  if (items) return `${items} clips`;
  if (track) return project.tracks.find((t) => t.id === track)?.name ?? "nothing";
  if (gap) return "an empty space";
  const mark = project.markers.find((m) => m.id === marker);
  return mark ? `marker at ${timeText(mark.frame)}` : "nothing";
}

/** The most likely next step. */
function next({ project, selection, marker, gap }: State): string {
  if (!project) return `Next: make a project (${shortcutFor("project.new")}) or open one (${shortcutFor("project.open")}).`;
  if (!project.media.length) return `Next: import videos, photos or sounds (${shortcutFor("media.import")}).`;
  if (!totalFrames(project)) return "Next: drag a file onto the timeline, or press its Add button.";
  if (gap) return `Next: close the gap (${shortcutFor("clip.delete")}).`;
  if (marker) return "Next: write a note on the right.";
  if (selection.length) return `Next: split at the playhead (${shortcutFor("clip.split")}) or delete (${shortcutFor("clip.delete")}).`;
  return `Next: play (${shortcutFor("playback.toggle")}), or click a clip to change it.`;
}
