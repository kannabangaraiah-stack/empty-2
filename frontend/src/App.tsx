import {
  AudioLines, Captions, CircleDashed, Download, Film, FolderOpen, Frame, Gauge, Image, Mic, MousePointerClick,
  Music, Play, Redo2, SlidersHorizontal, Sparkles, Type, Undo2, type LucideIcon,
} from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { ToolButton } from "./ToolButton";

const NEXT_STEP = "Not working yet. Comes next in Round 0.";
const LATER = "Not working yet. Arrives in a later round.";
const ROUND_1 = "Not working yet. Arrives in Round 1.";

const TABS: { name: string; icon: LucideIcon; later?: string }[] = [
  { name: "Media", icon: Image },
  { name: "Presets", icon: Sparkles, later: "Presets are ready-made looks. They arrive in a later round." },
  { name: "Text", icon: Type, later: "Titles and text styles arrive in a later round." },
  { name: "Sounds", icon: Music, later: "Music and sound effects arrive in a later round." },
];

const TRACKS: { name: string; kind: string; icon: LucideIcon; note?: string }[] = [
  { name: "Captions", kind: "captions", icon: Captions, note: "Captions arrive in Round 3" },
  ...[1, 2, 3].map((n) => ({ name: `Video ${n}`, kind: "video", icon: Film })),
  ...[1, 2, 3].map((n) => ({ name: `Voice ${n}`, kind: "voice", icon: Mic })),
  ...[1, 2, 3].map((n) => ({ name: `Audio ${n}`, kind: "audio", icon: AudioLines })),
];

export function App() {
  const [guides, setGuides] = useState(false);
  return (
    <div className="app">
      <header className="topbar">
        <h1>my-editor</h1>
        <span className="project">No project open</span>
        <ToolButton icon={Undo2} label="Undo" tip="Take back your last change." shortcut="Ctrl + Z" notYet={NEXT_STEP} />
        <ToolButton icon={Redo2} label="Redo" tip="Bring back what you undid." shortcut="Ctrl + Shift + Z" notYet={NEXT_STEP} />
        <span className="save"><CircleDashed size={16} aria-hidden /> Nothing to save yet</span>
        <ToolButton icon={Download} label="Export" tip="Make the finished video file." shortcut="Ctrl + E" notYet={LATER} />
      </header>

      <Library />

      <main className="panel preview" aria-labelledby="preview-title">
        <h2 id="preview-title">Preview</h2>
        <div className="stage">
          <div className="phone">
            <span className="phone-empty">Your video will show here</span>
            {guides && <div className="safe"><span>Keep words and faces inside</span></div>}
          </div>
        </div>
        <div className="controls">
          <ToolButton icon={Play} label="Play" tip="Play or pause the preview." shortcut="Space" notYet={ROUND_1} />
          <span className="time">
            <span className="sr">Current time </span>0:00.0<span aria-hidden> / </span><span className="sr"> of total time </span>0:00.0
          </span>
          <ToolButton
            icon={Frame} label="Safe zone" pressed={guides} onClick={() => setGuides(!guides)}
            tip="Show the area that phone app buttons usually do not cover. The guide is never part of your video."
          />
          <ToolButton
            icon={Gauge} label="Quality: Full" notYet={ROUND_1}
            tip="Switch the preview between Full and Half. Half is smoother on a slower laptop."
          />
        </div>
      </main>

      <aside className="panel settings" aria-labelledby="settings-title">
        <h2 id="settings-title">Clip settings</h2>
        <div className="empty">
          <SlidersHorizontal size={24} aria-hidden />
          <p>Nothing is selected</p>
          <p className="hint">When you click a clip in the timeline, its size, speed and volume will show here.</p>
        </div>
      </aside>

      <section className="panel timeline" aria-labelledby="timeline-title">
        <h2 id="timeline-title">Timeline</h2>
        <div className="tracks" tabIndex={0} role="group" aria-label="Timeline tracks">
          <ul>
            {TRACKS.map(({ name, kind, icon: Icon, note }) => (
              <li key={name} className={`track ${kind}`}>
                <span className="track-name"><Icon size={14} aria-hidden /> {name}</span>
                <span className="lane">{note}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <footer className="status">
        <MousePointerClick size={16} aria-hidden />
        <span>Selected: nothing</span>
        <span>Rough screen: only the library tabs and Safe zone work so far.</span>
      </footer>
    </div>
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
    (e.currentTarget.children[next] as HTMLElement).focus();
  };

  return (
    <section className="panel library" aria-labelledby="library-title">
      <h2 id="library-title">Library</h2>
      <div role="tablist" aria-labelledby="library-title" className="tabs" onKeyDown={onKey}>
        {TABS.map(({ name, icon: Icon }, i) => (
          <button
            key={name} type="button" role="tab" id={`tab-${name}`} title={`Show ${name}. Move between tabs with the left and right arrow keys.`}
            aria-selected={i === active} aria-controls="library-content" tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
          >
            <Icon size={16} aria-hidden />
            <span>{name}</span>
          </button>
        ))}
      </div>
      <div role="tabpanel" id="library-content" aria-labelledby={`tab-${tab.name}`} className="empty">
        {tab.later ? (
          <p className="hint">{tab.later}</p>
        ) : (
          <>
            <p>Drag files here or click Import</p>
            <ToolButton
              icon={FolderOpen} label="Import" primary shortcut="Ctrl + I" notYet={ROUND_1}
              tip="Choose videos, photos or sounds from your laptop. Your originals are never changed."
            />
            <p className="hint">Importing arrives in Round 1</p>
          </>
        )}
      </div>
    </section>
  );
}
