import {
  AudioLines, Captions, CircleAlert, CircleCheck, CircleDashed, Film, Image, LoaderCircle, Mic, MousePointerClick,
  Music, SlidersHorizontal, Sparkles, Type, type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { shortcutFor } from "./actions";
import { api } from "./api";
import { Dialogs } from "./Dialogs";
import { player } from "./player/player";
import { totalFrames } from "./project";
import { useEditor, type State } from "./store";
import { ToolButton } from "./ToolButton";
import { useTooltip } from "./tooltip";

const TABS: { name: string; icon: LucideIcon; later?: string }[] = [
  { name: "Media", icon: Image },
  { name: "Presets", icon: Sparkles, later: "Presets are ready-made looks. They arrive in a later round." },
  { name: "Text", icon: Type, later: "Titles and text styles arrive in a later round." },
  { name: "Sounds", icon: Music, later: "Music and sound effects arrive in a later round." },
];

type Track = { id: string; kind: string; name: string };
const numbered = (kind: string, name: string): Track[] => [1, 2, 3].map((n) => ({ id: `${kind}-${n}`, kind, name: `${name} ${n}` }));

/** Shown before a project is open. A project brings its own tracks. */
const EMPTY_TRACKS: Track[] = [
  { id: "captions", kind: "captions", name: "Captions" },
  ...numbered("video", "Video"), ...numbered("voice", "Voice"), ...numbered("audio", "Audio"),
];
const TRACK_ICONS: Record<string, LucideIcon> = { captions: Captions, video: Film, voice: Mic, audio: AudioLines };

export function App() {
  const state = useEditor();
  const { project, safeZone } = state;
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => { player.setCanvas(canvas.current); return () => player.setCanvas(null); }, []);

  useEffect(() => { document.title = project ? `${project.name} - my-editor` : "my-editor"; }, [project]);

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
        <ToolButton name="project.export" />
      </header>

      <Library />

      <main className="panel preview" aria-labelledby="preview-title">
        <h2 id="preview-title">Preview</h2>
        <div className="stage">
          <div className="phone">
            <canvas ref={canvas} width={1080} height={1920} aria-label="Preview of your video" role="img" />
            {!totalFrames(project) && <span className="phone-empty">Your video will show here</span>}
            {safeZone && <div className="safe"><span>Keep words and faces inside</span></div>}
          </div>
          {!project && <Welcome />}
        </div>
        <div className="controls">
          <ToolButton name="playback.toggle" />
          <span className="time">
            <span className="sr">Current time </span>0:00.0<span aria-hidden> / </span><span className="sr"> of total time </span>0:00.0
          </span>
          <ToolButton name="view.safeZone" pressed={safeZone} />
          <ToolButton name="view.quality" />
        </div>
      </main>

      <aside className="panel settings" aria-labelledby="settings-title">
        <h2 id="settings-title">Clip settings</h2>
        <div className="empty">
          <SlidersHorizontal size={24} aria-hidden />
          <p>Nothing is selected</p>
          <p className="hint">Once you can add clips (Round 1), click one to see its settings here.</p>
        </div>
      </aside>

      <section className="panel timeline" aria-labelledby="timeline-title">
        <h2 id="timeline-title">Timeline</h2>
        <div className="tracks" tabIndex={0} role="group" aria-label="Timeline tracks">
          <ul>
            {(project?.tracks ?? EMPTY_TRACKS).map(({ id, name, kind }) => {
              const Icon = TRACK_ICONS[kind];
              return (
                <li key={id} className={`track ${kind}`}>
                  <span className="track-name"><Icon size={14} aria-hidden /> {name}</span>
                  <span className="lane">{kind === "captions" && "Captions arrive in Round 3"}</span>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <StatusLine state={state} />
      <Dialogs />
    </div>
  );
}

function Welcome() {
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
      {noFfmpeg && (
        <p className="hint">FFmpeg, the free video tool, was not found. You can use this round without it. The Handbook shows how to install it.</p>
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

function StatusLine({ state: { project, message } }: { state: State }) {
  const next = project
    ? `Next: add videos (${shortcutFor("media.import")}), which arrives in Round 1. You can rename with ${shortcutFor("project.askRename")}.`
    : `Next: make a project (${shortcutFor("project.new")}) or open one (${shortcutFor("project.open")}).`;
  return (
    <footer className="status">
      <MousePointerClick size={16} aria-hidden />
      <span>Selected: nothing</span>
      <span>{next}</span>
      <span role="status" className={"message" + (message?.problem ? " problem" : "")}>
        <span key={message?.number}>{message?.text}</span>
      </span>
      <ToolButton name="help.handbook" />
    </footer>
  );
}

function Library() {
  const [active, setActive] = useState(0);
  const tab = TABS[active];

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (active + step + TABS.length) % TABS.length;
    setActive(next);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next].focus();
  };

  return (
    <section className="panel library" aria-labelledby="library-title">
      <h2 id="library-title">Library</h2>
      <div role="tablist" aria-labelledby="library-title" className="tabs" onKeyDown={onKey}>
        {TABS.map((t, i) => <TabButton key={t.name} name={t.name} icon={t.icon} selected={i === active} select={() => setActive(i)} />)}
      </div>
      <div role="tabpanel" id="library-content" aria-labelledby={`tab-${tab.name}`} className="empty">
        {tab.later ? (
          <p className="hint">{tab.later}</p>
        ) : (
          <>
            <p>Drag files here or click Import</p>
            <ToolButton name="media.import" />
            <p className="hint">Importing arrives in Round 1</p>
          </>
        )}
      </div>
    </section>
  );
}

function TabButton({ name, icon: Icon, selected, select }: { name: string; icon: LucideIcon; selected: boolean; select: () => void }) {
  const { props, tip } = useTooltip(<><span>Show {name}.</span><span>Shortcut: left and right arrow keys, once a tab is chosen</span></>);
  return (
    <>
      <button type="button" role="tab" id={`tab-${name}`} aria-selected={selected} aria-controls="library-content"
        tabIndex={selected ? 0 : -1} onClick={select} {...props}>
        <Icon size={16} aria-hidden />
        <span>{name}</span>
      </button>
      {createPortal(tip, document.body)}
    </>
  );
}
