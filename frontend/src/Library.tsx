import { AudioLines, CircleAlert, Image, LoaderCircle, Music, Search, Sparkles, Type, type LucideIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { action, run } from "./actions";
import { api, type Job } from "./api";
import { importJobs } from "./jobs";
import { openMenu } from "./Menu";
import { timeText, type Media } from "./project";
import { useEditor } from "./store";
import { ToolButton } from "./ToolButton";
import { useTooltip } from "./tooltip";

const TABS: { name: string; icon: LucideIcon; later?: string }[] = [
  { name: "Media", icon: Image },
  { name: "Presets", icon: Sparkles, later: "Presets are ready-made looks. They arrive in a later round." },
  { name: "Text", icon: Type, later: "Titles and text styles arrive in a later round." },
  { name: "Sounds", icon: Music, later: "A collection of music and sound effects arrives in a later round. You can already import your own sounds in the Media tab." },
];

/** The kind of data a Library item carries while it is dragged. The timeline looks for it. */
export const DRAG_TYPE = "application/x-my-editor-media";
/** While dragging, browsers hide the data itself, so the timeline reads the length here. */
export const dragged: { media: Media | null } = { media: null };

export function Library() {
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
      <div role="tabpanel" id="library-content" aria-labelledby={`tab-${tab.name}`} className="tab-content">
        {tab.later ? <div className="empty"><p className="hint">{tab.later}</p></div> : <MediaTab />}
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
      {tip}
    </>
  );
}

function MediaTab() {
  const { project, jobs } = useEditor();
  const [search, setSearch] = useState("");
  const media = project?.media ?? [];
  const imports = importJobs(jobs);
  if (!media.length && !imports.length)
    return (
      <div className="empty">
        <p>Drag files here or click Import</p>
        <ToolButton name="media.import" primary={!!project} />
        <p className="hint">
          {project
            ? "Import uses your files where they are. Dragging puts a copy inside the project. Originals are never changed."
            : action("media.import").blocked?.({ project } as never)}
        </p>
      </div>
    );
  const words = search.trim().toLowerCase();
  const found = media.filter((m) => m.name.toLowerCase().includes(words));
  const used = new Set(project?.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)));
  return (
    <>
      <div className="library-tools">
        <ToolButton name="media.import" />
        <label className="search">
          <Search size={16} aria-hidden /><span className="sr">Search the Library</span>
          <input type="search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>
      <ul className="media" aria-label="Files in this project">
        {imports.map((job) => <ImportRow key={job.id} job={job} />)}
        {found.map((m) => <MediaRow key={m.id} media={m} used={used.has(m.id)} />)}
      </ul>
      {!found.length && words && <p className="hint nothing">Nothing here is called "{search.trim()}".</p>}
    </>
  );
}

function ImportRow({ job }: { job: Job }) {
  const failed = job.state === "failed";
  return (
    <li className={"media-row" + (failed ? " failed" : "")}>
      <span className="thumb">{failed ? <CircleAlert size={20} aria-hidden /> : <LoaderCircle size={20} aria-hidden />}</span>
      <span className="media-text">
        <span className="media-name" title={job.name}>{job.name}</span>
        {failed
          ? <span className="problem" role="alert">{job.message}</span>
          : <span className="hint">{job.state === "waiting" ? "Waiting" : `Preparing, ${Math.round(job.progress * 100)}%`}</span>}
        {!failed && <progress value={job.progress} aria-label={`Preparing ${job.name}`} />}
      </span>
      <ToolButton name={failed ? "job.dismiss" : "job.cancel"} input={{ id: job.id }} aria={`${failed ? "Close" : "Cancel"} ${job.name}`} />
    </li>
  );
}

function MediaRow({ media, used }: { media: Media; used: boolean }) {
  const { folder, files } = useEditor();
  const state = files[media.id];
  const missing = state?.original === false;
  const length = media.kind === "image" ? "Photo" : timeText(media.kind === "video" ? media.frames : media.audioFrames);
  return (
    <li className="media-row" draggable tabIndex={0} aria-label={`${media.name}, ${length}, ${used ? "used" : "not used"}`}
      onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, media.id); e.dataTransfer.effectAllowed = "copy"; dragged.media = media; }}
      onDragEnd={() => { dragged.media = null; }}
      onDoubleClick={() => void run("media.addToTimeline", { id: media.id })}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) void run("media.addToTimeline", { id: media.id }); }}
      onContextMenu={(e) => openMenu(e, media.name, (["media.addToTimeline", "media.find", "media.remove"] as const).map((name) => ({ name, input: { id: media.id } })))}>
      <span className="thumb">
        {media.kind === "audio" || !state?.ready
          ? <AudioLines size={20} aria-hidden />
          : <img src={api.preview(folder!, media.id, "thumb.webp")} alt="" draggable={false} />}
      </span>
      <span className="media-text">
        <span className="media-name" title={media.name}>{media.name}</span>
        <span className="hint">{length} · {used ? "Used" : "Not used"}</span>
        {missing && <span className="problem">Original not found</span>}
        {!missing && media.pathKind === "absolute" && <span className="hint" title="Keep that drive connected, and do not move the file.">On another drive</span>}
      </span>
      {missing
        ? <ToolButton name="media.find" input={{ id: media.id }} aria={`Find file ${media.name}`} />
        : <ToolButton name="media.addToTimeline" input={{ id: media.id }} aria={`Add ${media.name}`} />}
      {!used && <ToolButton name="media.remove" input={{ id: media.id }} label="Remove" aria={`Remove ${media.name}`} />}
    </li>
  );
}
