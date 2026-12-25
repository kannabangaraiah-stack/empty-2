import { CircleAlert, CircleCheck, LoaderCircle, SlidersHorizontal, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isEvened, run, soundIsOff, soundsOf, type ActionName } from "./actions";
import { exportJob, levelJob } from "./jobs";
import { join, percent } from "./mix";
import { voicesNow } from "./player/peaks";
import { clipEnd, findMedia, FPS, isSound, timeText, type Clip, type Fit, type Project } from "./project";
import { RecorderPanel } from "./RecorderPanel";
import { useEditor } from "./store";
import { findClip, longestCrossfade, neighbours, speedText } from "./timeline";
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
  useEffect(() => { panel.current!.scrollTop = 0; }, [selection.join(), track, marker]);
  return (
    <aside className="panel settings" aria-labelledby="settings-title" ref={panel}>
      <RecorderPanel />
      <LevelCard />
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
          <div className="buttons">
            <ToolButton name="clip.toggleSound" icon={muted ? Volume2 : VolumeX} label={`${muted ? "Unmute" : "Mute"}${pictures.length ? " its sound" : ""}`} />
            <ToolButton name="clip.even" pressed={isEvened(project, sounds.map((c) => c.id))} />
          </div>
          {found.length === 1 && lead.track.kind === "audio" && <ToolButton name="track.duck" input={{ id: lead.track.id }} pressed={lead.track.duck} aria={`Lower under voice, for all of ${lead.track.name}`} />}
          {sounds[0].even && <p className="hint">Even level is on. The file measured {sounds[0].even.measured.toFixed(0)}, and now aims for about {sounds[0].even.target.toFixed(0)} LUFS (a measure of loudness). Quiet parts inside it stay quieter: raise those with volume points.</p>}
        </>
      ) : <p className="hint">{media?.kind === "image" ? "A photo has no sound." : "No sound is linked to this clip."}</p>}
      {media?.kind !== "image" && <Speed value={lead.clip.speed} />}
      {sounds.length > 0 && <Fades clips={sounds} project={project} />}
      {sounds.length === 1 && <Points clip={sounds[0]} />}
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

/** For sliders whose change is a lot of work: it is used shortly after the last move, not at every step. */
function useCalmly(value: number, use: (now: number) => void) {
  const [now, setNow] = useState(value);
  const timer = useRef<number>(undefined);
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => setNow(value), [value]);
  return [now, (next: number) => {
    setNow(next);
    clearTimeout(timer.current);
    // If the change was refused or limited, the slider goes back to what is true.
    timer.current = window.setTimeout(() => { use(next); setTimeout(() => setNow(latest.current)); }, 300);
  }] as const;
}

function Speed({ value }: { value: number }) {
  const { selection } = useEditor();
  const [now, setNow] = useCalmly(percent(value), (speed) => void run("clip.speed", { speed: speed / 100, ids: selection }));
  const speed = speedText(now / 100);
  return (
    <div className="field">
      <label className="field">
        <span>Speed: {speed}</span>
        <input type="range" min={25} max={400} step={5} value={now} aria-valuetext={`${speed}`} onChange={(e) => setNow(Number(e.target.value))} />
      </label>
      {(now < 50 || now > 200) && <p className="hint">At this speed voices can sound {now < 50 ? "hollow or stretched" : "choppy"}. 0.5x to 2x sounds best.</p>}
      {value !== 1 && <ToolButton name="clip.normalSpeed" />}
    </div>
  );
}

const seconds = (frames: number) => `${(frames / FPS).toFixed(1)} s`;

function Length({ label, value, most, change }: { label: string; value: number; most: number; change: (frames: number) => void }) {
  return (
    <label className="field">
      <span>{label}: {seconds(value)}</span>
      <input type="range" min={0} max={Math.max(most, value)} step={1} value={value} aria-valuetext={`${(value / FPS).toFixed(1)} seconds`}
        disabled={most < 1 && !value} onChange={(e) => change(Number(e.target.value))} />
    </label>
  );
}

function Fades({ clips, project }: { clips: Clip[]; project: Project }) {
  const [clip] = clips, media = new Map(project.media.map((m) => [m.id, m]));
  const pairs = clips.length === 1 ? neighbours(project, clip.id) : [];
  const blended = (side: "left" | "right") => pairs.some((p) => p[side].id === clip.id && join(p.left, p.right, media).before + join(p.left, p.right, media).after > 0);
  const most = Math.min(5 * FPS, ...clips.map((c) => c.length));
  return (
    <fieldset>
      <legend>Sound fades</legend>
      {blended("right") ? <p className="hint">The start is blended with the clip before.</p>
        : <Length label="Fade in" value={clip.fadeIn} most={most - clip.fadeOut} change={(frames) => void run("clip.fade", { edge: "in", frames })} />}
      {blended("left") ? <p className="hint">The end is blended with the clip after.</p>
        : <Length label="Fade out" value={clip.fadeOut} most={most - clip.fadeIn} change={(frames) => void run("clip.fade", { edge: "out", frames })} />}
      {pairs.map(({ left, right }) => <Crossfade key={right.id} project={project} left={left} right={right} name={right.id === clip.id ? "Crossfade with the clip before" : "Crossfade with the clip after"} />)}
    </fieldset>
  );
}

function Crossfade({ project, left, right, name }: { project: Project; left: Clip; right: Clip; name: string }) {
  const [now, setNow] = useCalmly(right.crossfade, (frames) => void run("clip.crossfade", { id: right.id, frames }));
  const most = longestCrossfade(project, left, right);
  return (
    <>
      <label className="field">
        <span>{name}: {seconds(now)}</span>
        <input type="range" min={0} max={Math.max(2, most, now)} step={1} value={now} disabled={most < 2} aria-valuetext={`${(now / FPS).toFixed(1)} seconds`} onChange={(e) => setNow(Number(e.target.value))} />
      </label>
      {most < 2 && <p className="hint">There is no spare sound around this cut to blend. Trim the end of the first clip or the start of the second one a little.</p>}
    </>
  );
}

function Points({ clip }: { clip: Clip }) {
  const { id, points } = clip;
  const seen = points.filter((p) => p.at >= clip.in && p.at <= clip.in + clip.length);
  return (
    <fieldset>
      <legend>Volume points</legend>
      <p className="hint">Make parts of this clip louder or quieter. You can also double-click the sound clip to add a point, then drag it. Delete removes the point you clicked.</p>
      {seen.map((p, n) => {
        const volume = Math.round(p.volume * 100), time = timeText(clip.start + p.at - clip.in, true);
        return (
          <div className="point-row" key={n}>
            <label className="field">
              <span>{time}: {volume}%</span>
              <input type="range" min={0} max={200} step={5} value={volume} aria-label={`Volume at ${time}`} aria-valuetext={`${volume} percent`}
                onChange={(e) => void run("point.move", { id, from: p.at, volume: Number(e.target.value) / 100 })} />
            </label>
            <ToolButton name="point.delete" input={{ id, at: p.at }} label="Delete" aria={`Delete point at ${time}`} />
          </div>
        );
      })}
      <div className="buttons">
        <ToolButton name="point.add" />
        {points.length > 1 && <ToolButton name="point.clear" input={{ id }} />}
      </div>
    </fieldset>
  );
}

function LevelCard() {
  const job = levelJob(useEditor().jobs);
  if (!job) return null;
  return (
    <section className="card" aria-label="Even voice level">
      <p role="status"><LoaderCircle size={16} aria-hidden /> Measuring how loud {job.name} is</p>
      <progress value={job.progress} aria-label="Measuring progress" />
      <p className="hint">{Math.round(job.progress * 100)}%. Your original files are only read, never changed.</p>
      <div className="buttons"><ToolButton name="job.cancel" input={{ id: job.id }} aria="Cancel measuring" /></div>
    </section>
  );
}

function TrackPanel({ id }: { id: string }) {
  const { project } = useEditor();
  const track = project?.tracks.find((t) => t.id === id);
  if (!project || !track) return null;
  const input = { id };
  return (
    <div className="fields">
      <p className="media-name">{track.name}</p>
      {track.kind === "video" && <p className="hint">Video 3 is in front of Video 2, and Video 2 is in front of Video 1.</p>}
      {isSound(track) && <Volume name="track.volume" input={input} value={track.volume} label="Track volume" />}
      {track.kind === "voice" && track.clips.length > 0 && (
        <ToolButton name="clip.even" input={{ ids: track.clips.map((c) => c.id) }} pressed={isEvened(project, track.clips.map((c) => c.id))} />
      )}
      {track.kind === "audio" && (
        <fieldset>
          <legend>Music under a voice</legend>
          <ToolButton name="track.duck" input={input} pressed={track.duck} />
          {track.duck ? (
            <>
              <label className="field">
                <span>How much lower: {Math.round(track.duckAmount * 100)}%</span>
                <input type="range" min={10} max={100} step={5} value={Math.round(track.duckAmount * 100)} aria-valuetext={`${Math.round(track.duckAmount * 100)} percent lower`}
                  onChange={(e) => void run("track.duckAmount", { id, amount: Number(e.target.value) / 100 })} />
              </label>
              <p className="hint">{voicesNow(project).length
                ? "Striped parts on the timeline show where a voice makes this track quieter."
                : "No speech was found on a Voice track yet. Drag your voice, or the sound of a video, up to a Voice track."}</p>
            </>
          ) : <p className="hint">This track gets quieter by itself while someone speaks on a Voice track.</p>}
        </fieldset>
      )}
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
    <section className="card" aria-label="Export">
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
          {job.result.tooLoudAt != null && (
            <>
              <p className="problem"><CircleAlert size={16} aria-hidden /> The sound was too loud</p>
              <p>From {timeText(job.result.tooLoudAt)} it was louder than a video file can hold, so it may crackle. Turn it down, then export again.</p>
              <ToolButton name="sound.turnDown" input={{ loudest: job.result.loudest, job: job.id }} />
            </>
          )}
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
