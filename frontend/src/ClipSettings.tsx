import { CircleAlert, CircleCheck, LoaderCircle, SlidersHorizontal, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef } from "react";
import { run, soundIsOff, soundsOf, type ActionName } from "./actions";
import { exportJob } from "./jobs";
import { clipEnd, findMedia, isSound, timeText, type Fit } from "./project";
import { useEditor } from "./store";
import { findClip } from "./timeline";
import { ToolButton } from "./ToolButton";

export function ClipSettings() {
  const { project, selection, track, marker } = useEditor();
  const [title, content] =
    selection.length ? ["Clip settings", <Clips key={selection.join()} />]
    : track ? ["Track settings", <TrackPanel key={track} id={track} />]
    : marker ? ["Marker", <MarkerPanel key={marker} id={marker} />]
    : ["Clip settings", (
      <div className="empty" key="none">
        <SlidersHorizontal size={24} aria-hidden />
        <p>Nothing is selected</p>
        <p className="hint">{project?.media.length ? "Click a clip to change it. Click a track's name for its volume." : "Add something to the timeline, then click it to see its settings here."}</p>
      </div>
    )];
  // A newly chosen clip starts at the top of the panel, where its name is.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current!.scrollTop = 0; }, [selection, track, marker]);
  return (
    <aside className="panel settings" aria-labelledby="settings-title" ref={panel}>
      <ExportCard />
      <h2 id="settings-title">{title}</h2>
      {content}
    </aside>
  );
}

function Volume({ name, input, value, label }: { name: ActionName; input?: object; value: number; label: string }) {
  const percent = Math.round(value * 100);
  return (
    <label className="field">
      <span>{label}: {percent}%</span>
      <input type="range" min={0} max={200} step={5} value={percent} aria-valuetext={`${percent} percent`}
        onChange={(e) => void run(name, { ...input, volume: Number(e.target.value) / 100 })} />
    </label>
  );
}

const FITS: { fit: Fit; label: string; hint: string }[] = [
  { fit: "blur", label: "Blur background", hint: "All of the picture, over a blurred copy" },
  { fit: "fit", label: "Fit", hint: "All of the picture, with black bars" },
  { fit: "fill", label: "Fill", hint: "No bars, but the edges are cut off" },
];

function Clips() {
  const state = useEditor();
  const project = state.project!;
  const found = state.selection.map((id) => findClip(project, id)).filter((f) => f !== null);
  if (!found.length) return null;
  const pictures = found.filter((f) => f.track.kind === "video");
  const sounds = soundsOf(state).map((id) => findClip(project, id)!.clip);
  const lead = pictures[0] ?? found[0];
  const media = findMedia(project, lead.clip.mediaId);
  const items = new Set(found.map((f) => f.clip.link ?? f.clip.id)).size;
  const muted = soundIsOff(state);
  return (
    <div className="fields">
      <p className="media-name" title={media?.name}>{items > 1 ? `${items} clips` : media?.name}</p>
      {items === 1 && (
        <p className="hint">
          {lead.track.name}{sounds.length > 0 && lead.track.kind === "video" && ", with its own sound"}<br />
          From {timeText(lead.clip.start, true)} to {timeText(clipEnd(lead.clip), true)}<br />
          Lasts {timeText(lead.clip.length, true)}
        </p>
      )}
      {sounds.length > 0 ? (
        <>
          <Volume name="clip.volume" value={sounds[0].volume} label="Volume" />
          <ToolButton name="clip.toggleSound" icon={muted ? Volume2 : VolumeX} label={`${muted ? "Unmute" : "Mute"}${pictures.length ? " its sound" : ""}`} />
        </>
      ) : <p className="hint">{media?.kind === "image" ? "A photo has no sound." : "No sound is linked to this clip."}</p>}
      {found.some((f) => f.clip.link) && <ToolButton name="clip.unlink" />}
      {pictures.length > 0 && (
        <fieldset>
          <legend>Fill the tall frame</legend>
          {FITS.map(({ fit, label, hint }) => (
            <label key={fit} className="choice">
              <input type="radio" name="fit" checked={pictures.every((f) => f.clip.fit === fit)} onChange={() => void run("clip.fit", { fit })} />
              <span>{label}<span className="hint">{hint}</span></span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="buttons">
        <ToolButton name="clip.trimStart" />
        <ToolButton name="clip.trimEnd" />
      </div>
    </div>
  );
}

function TrackPanel({ id }: { id: string }) {
  const track = useEditor().project?.tracks.find((t) => t.id === id);
  if (!track) return null;
  const input = { id };
  return (
    <div className="fields">
      <p className="media-name">{track.name}</p>
      {track.kind === "video" && <p className="hint">Video 3 is in front of Video 2, and Video 2 is in front of Video 1.</p>}
      {isSound(track) && <Volume name="track.volume" input={input} value={track.volume} label="Track volume" />}
      <div className="buttons">
        {isSound(track) && <ToolButton name="track.mute" input={input} pressed={track.muted} />}
        {isSound(track) && <ToolButton name="track.solo" input={input} pressed={track.solo} />}
        {track.kind === "video" && <ToolButton name="track.hide" input={input} pressed={track.hidden} />}
        <ToolButton name="track.lock" input={input} pressed={track.locked} />
      </div>
    </div>
  );
}

function MarkerPanel({ id }: { id: string }) {
  const marker = useEditor().project?.markers.find((m) => m.id === id);
  if (!marker) return null;
  return (
    <div className="fields">
      <p>At {timeText(marker.frame, true)}</p>
      <label className="field">
        <span>Note</span>
        <input value={marker.note} maxLength={500} placeholder="For example: beat drops here" autoComplete="off"
          onChange={(e) => void run("marker.note", { id, note: e.target.value })} />
      </label>
      <div className="buttons"><ToolButton name="marker.delete" /></div>
    </div>
  );
}

const megabytes = (bytes = 0) => (bytes < 1e6 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
const left = (seconds: number | null, progress: number) =>
  progress > 0.98 ? "Finishing" : seconds === null ? "Working out the time left" : seconds < 60 ? seconds < 2 ? "About 1 second left" : `About ${seconds} seconds left` : `About ${Math.round(seconds / 60)} min left`;

/** The export runs in the background, so this is a small card and not a window in the way. */
function ExportCard() {
  const job = exportJob(useEditor().jobs);
  if (!job) return null;
  const input = { id: job.id };
  const percent = Math.floor(job.progress * 100);
  return (
    <section className="export" aria-label="Export">
      {(job.state === "waiting" || job.state === "working") && (
        <>
          <p><LoaderCircle size={16} aria-hidden /> Exporting, {percent}%</p>
          <progress value={job.progress} aria-label="Export progress" />
          <p className="hint">{left(job.secondsLeft, job.progress)}. You can keep editing. Those changes go into the next export.</p>
          <div className="buttons"><ToolButton name="job.cancel" input={input} aria="Cancel export" /></div>
        </>
      )}
      {job.state === "done" && (
        <>
          <p><CircleCheck size={16} aria-hidden /> Export finished</p>
          <p className="file">{job.result.name}</p>
          <p className="hint">{megabytes(job.result.bytes)}, in {job.result.file?.replace(/[\\/][^\\/]*$/, "")}</p>
          <div className="buttons">
            <ToolButton name="export.show" input={input} primary />
            <ToolButton name="job.dismiss" input={input} aria="Close export message" />
          </div>
        </>
      )}
      {(job.state === "failed" || job.state === "cancelled") && (
        <>
          <p className={job.state === "failed" ? "problem" : ""}><CircleAlert size={16} aria-hidden /> {job.state === "failed" ? "The export did not finish" : "Export cancelled"}</p>
          {job.message && <p>{job.message}</p>}
          <div className="buttons"><ToolButton name="job.dismiss" input={input} aria="Close export message" /></div>
        </>
      )}
    </section>
  );
}
