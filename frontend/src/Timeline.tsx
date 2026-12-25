import { AudioLines, Captions, Film, Headphones, Link2, Lock, MapPin, Mic, VolumeX, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent, type RefObject } from "react";
import { run, timelineView } from "./actions";
import { api } from "./api";
import { DRAG_TYPE, dragged } from "./Library";
import { openMenu } from "./Menu";
import { join, levelAt, sourceFrame, type Join, type Shape } from "./mix";
import { peaksNow, shapesNow, voicesNow } from "./player/peaks";
import { player, usePlayhead, usePlaying } from "./player/player";
import { clipEnd, findMedia, FPS, isSound, timeText, totalFrames, type Clip, type Media, type Project, type Track } from "./project";
import { uiScale } from "./scale";
import { useRecorder } from "./recorder";
import { getState, say, set, useEditor } from "./store";
import { addMedia, changeFade, findClip, findGap, IMAGE_FRAMES, moveClips, NO_CONTROLS, putPoint, snap, speedText, trimClip, withLinks } from "./timeline";
import { ToolButton } from "./ToolButton";
import { useTooltip } from "./tooltip";

const numbered = (kind: Track["kind"], name: string): Track[] =>
  [1, 2, 3].map((n) => ({ id: `${kind}-${n}`, kind, name: `${name} ${n}`, clips: [], ...NO_CONTROLS }));
/** Shown before a project is open. A project brings its own tracks. */
const EMPTY_TRACKS: Track[] = [
  { id: "captions", kind: "captions", name: "Captions", clips: [], ...NO_CONTROLS },
  ...numbered("video", "Video"), ...numbered("voice", "Voice"), ...numbered("audio", "Audio"),
];
const TRACK_ICONS: Record<string, LucideIcon> = { captions: Captions, video: Film, voice: Mic, audio: AudioLines };
const HEADER = 236; // Width of the track names, in screen points. The same number is in styles.css.
const VOLUME_SCALE = 38; // Percent of a clip's height for 100% volume.
const DOUBLE_CLICK_MS = 450;
const SNAP_REACH = 8; // Screen points.
const CLIP_MENU = ["clip.split", "clip.copy", "clip.cut", "clip.duplicate", "clip.toggleSound", "clip.unlink", "clip.delete", "clip.deleteAndClose"] as const;

/** A drag that has not been dropped yet: what the project would look like, and what to do when it is dropped. */
interface Drag { project: Project; snapAt: number | null; drop: () => void; clip?: string; label?: string }

export function Timeline() {
  const { project, zoom, snapping, marker, gap } = useEditor();
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 800 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [ghost, setGhost] = useState<{ track: string; start: number; length: number; problem: string | null } | null>(null);
  const lastPress = useRef({ clip: "", at: 0, x: 0 });
  const { phase } = useRecorder();
  const shown = drag?.project ?? project;
  const lines = shown && shapesNow(shown);
  const voices = shown ? voicesNow(shown) : [];
  const known = new Map(shown?.media.map((m) => [m.id, m]));
  const end = totalFrames(project);
  const width = Math.max(end * zoom + view.width / 2, view.width);

  const look = () => {
    const el = scroller.current!;
    const next = { left: el.scrollLeft, width: Math.max(100, el.clientWidth - HEADER) };
    timelineView.width = next.width;
    setView((old) => (old.left === next.left && old.width === next.width ? old : next));
  };
  useEffect(() => {
    const watch = new ResizeObserver(look);
    watch.observe(scroller.current!);
    return () => watch.disconnect();
  }, []);
  useKeepPlayheadInPlace(scroller, zoom);
  useEffect(() => { if (project) scroller.current?.focus({ preventScroll: true }); }, [project?.id]);

  /** The frame under the mouse. */
  const frameAt = (clientX: number) =>
    Math.max(0, Math.round((clientX / uiScale() - scroller.current!.getBoundingClientRect().left / uiScale() - HEADER + scroller.current!.scrollLeft) / zoom));

  const scrub = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !project) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    player.pause();
    const before = player.frame;
    const go = (x: number) => player.seek(frameAt(x));
    go(e.clientX);
    const stop = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; window.removeEventListener("keydown", escape, true); };
    const escape = (key: globalThis.KeyboardEvent) => { if (key.key === "Escape") { key.stopPropagation(); player.seek(before); stop(); } };
    el.onpointermove = (move) => go(move.clientX);
    el.onpointerup = el.onpointercancel = stop;
    window.addEventListener("keydown", escape, true);
  };

  /** Follows the mouse from pressing a clip until letting go. Esc cancels. */
  const grab = (e: PointerEvent<HTMLElement>, clip: Clip) => {
    if (e.button !== 0) return;
    const { selection } = getState();
    const wasSelected = selection.includes(clip.id);
    const adding = e.ctrlKey || e.metaKey || e.shiftKey;
    const pair = withLinks(project!, [clip.id]);
    if (adding) {
      run("clip.select", { ids: wasSelected ? selection.filter((id) => !pair.includes(id)) : [...selection, ...pair] });
      return;
    }
    if (!wasSelected) run("clip.select", { ids: pair });
    const el = scroller.current!; // Not the clip itself: it is redrawn elsewhere when it changes track.
    const { edge, fade, point } = (e.target as HTMLElement).dataset as { edge?: "start" | "end"; fade?: "in" | "out"; point?: string };
    const tall = (e.target as HTMLElement).closest(".clip")!.getBoundingClientRect().height;
    const again = lastPress.current.clip === clip.id && e.timeStamp - lastPress.current.at < DOUBLE_CLICK_MS && Math.abs(e.clientX - lastPress.current.x) < 5;
    lastPress.current = { clip: again ? "" : clip.id, at: e.timeStamp, x: e.clientX };
    const ids = [clip.id, ...getState().selection.filter((id) => id !== clip.id)];
    const from = { x: e.clientX, scroll: scroller.current!.scrollLeft };
    const start = getState().project!;
    let latest: Drag | null = null;
    // Volume points go on sounds. Double-clicking a video adds one to its own sound.
    const heard = pair.map((id) => findClip(start, id)!).find((f) => isSound(f.track))?.clip;
    el.setPointerCapture(e.pointerId);

    const rowsTo = (y: number) => {
      const under = document.elementsFromPoint(from.x, y).find((n) => (n as HTMLElement).dataset?.track) as HTMLElement | undefined;
      const lead = findClip(start, clip.id)!.track;
      const alike = start.tracks.filter((t) => (isSound(lead) ? isSound(t) : t.kind === lead.kind));
      const to = alike.findIndex((t) => t.id === under?.dataset.track);
      return to < 0 ? 0 : to - alike.indexOf(lead);
    };
    const move = (m: globalThis.PointerEvent) => {
      if (!latest && Math.abs(m.clientX - from.x) < 4 && Math.abs(m.clientY - e.clientY) < 4) return;
      const raw = Math.round(((m.clientX - from.x) / uiScale() + scroller.current!.scrollLeft - from.scroll) / zoom);
      try {
        if (fade) {
          const frames = clip[fade === "in" ? "fadeIn" : "fadeOut"] + (fade === "in" ? raw : -raw);
          const next = changeFade(start, [clip.id], fade, frames);
          const now = findClip(next, clip.id)!.clip[fade === "in" ? "fadeIn" : "fadeOut"];
          setDrag(latest = { project: next, snapAt: null, clip: clip.id, label: `Fade ${fade} ${(now / FPS).toFixed(1)} s`, drop: () => run("clip.fade", { edge: fade, frames: now, ids: [clip.id] }) });
          return;
        }
        if (point !== undefined) {
          const from = Number(point), old = clip.points.find((p) => p.at === from)!;
          const volume = Math.max(0, Math.min(2, Math.round((old.volume - ((m.clientY - e.clientY) / tall) * (100 / VOLUME_SCALE)) * 20) / 20));
          const next = putPoint(start, clip.id, from + raw, volume, from);
          setDrag(latest = { project: next, snapAt: null, clip: clip.id, label: `Volume ${Math.round(volume * 100)}%`, drop: () => { run("point.move", { id: clip.id, from, at: from + raw, volume }); run("point.select", { clip: clip.id, at: findClip(next, clip.id)!.clip.points[clip.points.indexOf(old)].at }); } });
          return;
        }
      } catch (refusal) {
        latest = { project: start, snapAt: null, drop: () => say((refusal as Error).message, true) };
        return;
      }
      const moving = withLinks(start, ids);
      const clips = moving.map((id) => findClip(start, id)!.clip);
      const edges = edge ? [(edge === "start" ? clip.start : clipEnd(clip)) + raw] : clips.flatMap((c) => [c.start + raw, clipEnd(c) + raw]);
      const snapped = getState().snapping && !m.altKey ? snap(start, edges, player.frame, SNAP_REACH / zoom, moving) : null;
      const frames = raw + (snapped?.shift ?? 0);
      const rows = edge ? 0 : rowsTo(m.clientY);
      const attempt = (r: number): Drag => ({
        project: edge ? trimClip(start, clip.id, edge, frames).project : moveClips(start, ids, frames, r).project,
        snapAt: snapped?.at ?? null,
        drop: () => run(edge ? "clip.trim" : "clip.move", edge ? { id: clip.id, edge, frames } : { ids, frames, rows: r }),
      });
      try { latest = attempt(rows); } catch (refusal) {
        // Keep showing the last allowed place. Letting go before any allowed place says what is wrong.
        latest ??= { project: start, snapAt: null, drop: () => set({ message: { text: (refusal as Error).message, problem: true, number: Date.now() } }) };
      }
      setDrag(latest);
    };
    const finish = (drop: boolean) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", escape, true);
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      setDrag(null);
      if (drop && latest) latest.drop();
      else if (drop && point !== undefined) run("point.select", { clip: clip.id, at: Number(point) });
      else if (drop && again && heard) run("point.add", { id: heard.id, at: Math.min(heard.in + heard.length, Math.max(heard.in, frameAt(from.x) - heard.start + heard.in)) });
      else if (drop && wasSelected) run("clip.select", { ids: pair }); // A plain click on one of several selected clips.
    };
    const up = () => finish(true);
    const stop = () => finish(false);
    // While the mouse button is down, keys do nothing except Esc. Otherwise the clip could change under the mouse.
    const escape = (key: globalThis.KeyboardEvent) => { key.stopPropagation(); key.preventDefault(); if (key.key === "Escape") finish(false); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", escape, true);
  };

  /** Where a Library item would land. */
  const landing = (e: DragEvent, track: Track) => {
    const media = dragged.media;
    if (!media || !project) return null;
    const length = media.kind === "image" ? IMAGE_FRAMES : media.kind === "video" ? media.frames : media.audioFrames;
    let start = frameAt(e.clientX);
    if (getState().snapping) start += snap(project, [start, start + length], player.frame, SNAP_REACH / zoom)?.shift ?? 0;
    start = Math.max(0, start);
    try {
      const changed = addMedia(project, media.id, track.id, start);
      return { track: track.id, start: findClip(changed.project, changed.select[0])!.clip.start, length, problem: null };
    } catch (refusal) {
      return { track: track.id, start, length, problem: (refusal as Error).message };
    }
  };

  const chooseGap = (track: Track, x: number) => {
    const frame = frameAt(x);
    set({ selection: [], track: null, marker: null, point: null, gap: project && findGap(project, track.id, frame) ? { track: track.id, frame } : null });
  };
  const chosenGap = gap && project && findGap(project, gap.track, gap.frame);

  const silent = (track: Track) => isSound(track) && (track.muted || (!track.solo && (shown?.tracks ?? []).some((t) => t.solo && isSound(t))));

  return (
    <section className="panel timeline" aria-labelledby="timeline-title">
      <div className="timeline-tools">
        <h2 id="timeline-title">Timeline</h2>
        <ToolButton name="clip.split" /><ToolButton name="clip.delete" /><ToolButton name="clip.deleteAndClose" />
        <ToolButton name="clip.copy" /><ToolButton name="clip.cut" /><ToolButton name="clip.paste" /><ToolButton name="clip.duplicate" />
        <span className="spacer" />
        <ToolButton name="voice.record" pressed={phase !== "off"} label={phase === "recording" ? "Stop recording" : "Record voice"} />
        <ToolButton name="marker.add" />
        <ToolButton name="timeline.snapping" pressed={snapping} />
        <ToolButton name="timeline.zoomOut" /><ToolButton name="timeline.zoomIn" /><ToolButton name="timeline.fit" />
      </div>
      <div className="tracks" ref={scroller} tabIndex={0} role="group" aria-label="Timeline tracks" onScroll={look}
        onWheel={(e) => { if (e.ctrlKey) run(e.deltaY < 0 ? "timeline.zoomIn" : "timeline.zoomOut"); }}>
        <div className="tracks-inside" style={{ width: HEADER + width }}>
          <div className="ruler-row">
            <span className="corner">Time</span>
            <div className="ruler" onPointerDown={scrub}>
              <Ticks zoom={zoom} left={view.left} width={view.width} />
              {project?.markers.map((m) => (
                <button key={m.id} type="button" className="marker" style={{ left: m.frame * zoom }} aria-pressed={marker === m.id} title={m.note || "Marker without a note"}
                  aria-label={`Marker at ${timeText(m.frame)}${m.note && `: ${m.note}`}`} tabIndex={marker === m.id || (!marker && m === project.markers[0]) ? 0 : -1}
                  onPointerDown={(e) => e.stopPropagation()} onClick={() => run("marker.select", { id: m.id })}>
                  <MapPin size={16} aria-hidden />
                </button>
              ))}
            </div>
          </div>
          <ul>
            {(shown?.tracks ?? EMPTY_TRACKS).map((track) => (
              <li key={track.id} data-track={track.id} className={`track ${track.kind}${track.locked ? " locked" : ""}${track.hidden || silent(track) ? " off" : ""}`}
                onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); const to = landing(e, track); setGhost(to); e.dataTransfer.dropEffect = to?.problem ? "none" : "copy"; } }}
                onDragLeave={() => setGhost(null)}
                onDrop={(e) => {
                  const id = e.dataTransfer.getData(DRAG_TYPE), to = landing(e, track);
                  setGhost(null);
                  if (id && to) { e.preventDefault(); void run("media.addToTimeline", { id, track: track.id, frame: to.start }); scroller.current?.focus({ preventScroll: true }); }
                }}>
                <TrackHeader track={track} active={!!project} />
                <div className="lane"
                  onPointerDown={(e) => { if (e.target === e.currentTarget && e.button === 0) { chooseGap(track, e.clientX); scrub(e); } }}
                  onContextMenu={(e) => { if (e.target === e.currentTarget && project) { chooseGap(track, e.clientX); openMenu(e, "Empty space", [{ name: "gap.close" }, { name: "clip.paste" }]); } }}>
                  {track.kind === "captions" && <span className="lane-note">Captions arrive in Round 3</span>}
                  {chosenGap && gap?.track === track.id && !drag && <span className="gap" style={{ left: chosenGap.start * zoom, width: chosenGap.length * zoom }} />}
                  {track.clips.map((clip) => <ClipBox key={clip.id} clip={clip} track={track} media={findMedia(shown!, clip.mediaId)} zoom={zoom} grab={grab} dragging={!!drag && !drag.label} joined={[join(track.clips[track.clips.indexOf(clip) - 1], clip, known), join(clip, track.clips[track.clips.indexOf(clip) + 1], known)]} ducked={track.duck && track.kind === "audio" && voices.length > 0} line={lines?.get(clip.id)} label={drag?.clip === clip.id ? drag.label : undefined} />)}
                  {isSound(track) && track.clips.map((clip, n) => {
                    const { before, after } = join(track.clips[n - 1], clip, known);
                    return before + after > 0 && <span key={clip.id} className="crossfade" title={`Crossfade, ${((before + after) / FPS).toFixed(1)} s`} style={{ left: (clip.start - before) * zoom, width: (before + after) * zoom }} />;
                  })}
                  {track.duck && track.kind === "audio" && voices.map(([first, last]) => <span key={first} className="ducked" title="Quieter here, because of a voice" style={{ left: first * zoom, width: (last - first) * zoom }} />)}
                  {ghost?.track === track.id && <span className={"ghost" + (ghost.problem ? " problem" : "")} style={{ left: ghost.start * zoom, width: ghost.length * zoom }}>{ghost.problem}</span>}
                </div>
              </li>
            ))}
          </ul>
          {project && <Playhead zoom={zoom} scroller={scroller} />}
          {drag?.snapAt != null && <div className="snap-line" style={{ left: HEADER + drag.snapAt * zoom }} />}
        </div>
      </div>
    </section>
  );
}

/** Zooming keeps the playhead at the same place on the screen, if it is visible. */
function useKeepPlayheadInPlace(scroller: RefObject<HTMLDivElement | null>, zoom: number) {
  const before = useRef(zoom);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const at = player.frame * before.current - el.scrollLeft;
    const visible = at >= 0 && at <= el.clientWidth - HEADER;
    el.scrollLeft = visible ? player.frame * zoom - at : (el.scrollLeft / before.current) * zoom;
    before.current = zoom;
  }, [zoom]);
}

const STEPS = [1, 5, 10, 15, 30, 60, 150, 300, 450, 900, 1800, 3600, 9000, 18000, 36000, 108000];
function Ticks({ zoom, left, width }: { zoom: number; left: number; width: number }) {
  const every = STEPS.find((s) => s * zoom >= 70) ?? 216000;
  const first = Math.floor(left / zoom / every);
  const count = Math.ceil(width / (every * zoom)) + 2;
  return Array.from({ length: count }, (_, n) => (first + n) * every).map((f) => (
    <span key={f} className="tick" style={{ left: f * zoom }}>{every < FPS ? timeText(f, true) : timeText(f).replace(/\.0$/, "")}</span>
  ));
}

function Playhead({ zoom, scroller }: { zoom: number; scroller: RefObject<HTMLDivElement | null> }) {
  const frame = usePlayhead();
  const playing = usePlaying();
  useEffect(() => {
    // Keep the playhead in view, turning a page at a time.
    const el = scroller.current!;
    const x = frame * zoom, seen = el.clientWidth - HEADER;
    if (x < el.scrollLeft || x > el.scrollLeft + seen - 10) el.scrollLeft = playing === -1 ? x - seen + 60 : x - 60;
  }, [frame, playing]);
  return <div className="playhead" data-frame={frame} style={{ left: HEADER + frame * zoom }} />;
}

function TrackHeader({ track, active }: { track: Track; active: boolean }) {
  const Icon = TRACK_ICONS[track.kind];
  const input = { id: track.id };
  const chosen = useEditor().track === track.id;
  const { props, tip } = useTooltip("Show this track's volume and other settings on the right.");
  return (
    <div className="track-head">
      {active && track.kind !== "captions" ? (
        <button type="button" className="track-name" aria-pressed={chosen} onClick={() => run("track.select", input)} {...props}>
          <Icon size={14} aria-hidden /> {track.name}{track.solo && <span className="solo"><Headphones size={16} aria-hidden /><span className="sr">, solo</span></span>}
        </button>
      ) : <span className="track-name"><Icon size={14} aria-hidden /> {track.name}</span>}
      {tip}
      {active && track.kind !== "captions" && (
        <>
          {track.kind === "video"
            ? <ToolButton name="track.hide" input={input} pressed={track.hidden} aria={`Hide ${track.name}`} />
            : <ToolButton name="track.mute" input={input} pressed={track.muted} aria={`Mute ${track.name}`} />}
          <ToolButton name="track.lock" input={input} pressed={track.locked} aria={`Lock ${track.name}`} />
        </>
      )}
    </div>
  );
}

function ClipBox({ clip, track, media, zoom, grab, dragging, line, label, joined, ducked }: {
  /** The crossfades with the clips before and after. */
  joined: [Join, Join]; ducked: boolean;
  line?: Shape; label?: string; clip: Clip; track: Track; media?: Media; zoom: number; dragging: boolean; grab: (e: PointerEvent<HTMLElement>, clip: Clip) => void;
}) {
  const { project, selection, folder, files } = useEditor();
  // A video shows that its own sound is off, because the sound's track may be out of view.
  const muted = clip.muted || (!!clip.link && !!project?.tracks.some((t) => t.clips.some((c) => c.link === clip.link && c.muted)));
  const selected = selection.includes(clip.id);
  const sound = isSound(track);
  const extras = [clip.speed !== 1 && speedText(clip.speed), clip.even && "even level"].filter(Boolean);
  const blended = joined.map((j) => j.before + j.after > 0);
  /** Said by screen readers. On the screen these are drawn. */
  const described = !sound ? [] : [
    clip.fadeIn > 0 && !blended[0] && "fades in", clip.fadeOut > 0 && !blended[1] && "fades out", blended.includes(true) && "with crossfade",
    clip.points.length > 0 && `${clip.points.length} volume point${clip.points.length > 1 ? "s" : ""}`, ducked && "quieter under voices",
  ].filter(Boolean);
  const width = clip.length * zoom;
  const ready = files[clip.mediaId]?.ready;
  const picture = !sound && ready && media ? `url("${api.preview(folder!, clip.mediaId, "thumb.webp")}")` : undefined;
  return (
    <button type="button" data-clip={clip.id} className={"clip" + (selected ? " selected" : "") + (clip.muted ? " muted" : "") + (dragging && selected ? " dragging" : "")}
      style={{ left: clip.start * zoom, width }} aria-pressed={selected} tabIndex={selected || (!selection.length && track.clips[0] === clip) ? 0 : -1}
      aria-label={`${media?.name ?? "Missing file"}${sound ? ", sound" : ""}, on ${track.name}, at ${timeText(clip.start)}, lasts ${timeText(clip.length)}${muted ? ", muted" : ""}${[...extras, ...described].map((x) => `, ${x}`).join("")}${track.locked ? ", locked" : ""}${track.hidden ? ", hidden" : ""}`}
      onPointerDown={(e) => grab(e, clip)}
      onClick={(e) => { if (e.detail === 0) run("clip.select", { ids: withLinks(getState().project!, [clip.id]) }); }}
      onContextMenu={(e) => { if (!selected) run("clip.select", { ids: withLinks(getState().project!, [clip.id]) }); const { point } = (e.target as HTMLElement).dataset;
        openMenu(e, "Clip", [...(point ? [{ name: "point.delete" as const, input: { id: clip.id, at: Number(point) } }] : []), ...CLIP_MENU.map((name) => ({ name })), ...(sound ? [{ name: "clip.even" as const }, { name: "point.add" as const }] : [])]); }}>
      {sound && ready && media && line && <Waveform clip={clip} width={width} line={line} />}
      {sound && <SoundHandles clip={clip} zoom={zoom} selected={selected} locked={track.locked} joined={joined} />}
      {picture && <span className="clip-picture" style={{ backgroundImage: picture }} />}
      <span className={"clip-name" + (label ? " told" : "")} style={joined[0].after ? { paddingLeft: joined[0].after * zoom + 8 } : undefined}>
        {track.locked && <Lock size={12} aria-hidden />}{clip.link && <Link2 size={12} aria-hidden />}{muted && <VolumeX size={12} aria-hidden />}
        {label ?? [...extras, media?.name ?? "Missing file"].join(" · ")}
      </span>
      {!track.locked && <><span className="edge start" data-edge="start" /><span className="edge end" data-edge="end" /></>}
    </button>
  );
}

/** The shape of the sound as you will hear it, with its volume changes: one bar for each loudest moment. */
function Waveform({ clip, width, line }: { clip: Clip; width: number; line: Shape }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const bars = Math.min(4000, Math.max(1, Math.round(width)));
  const loud = peaksNow(clip.mediaId);
  const raise = clip.even ? 10 ** ((clip.even.target - clip.even.measured) / 20) : 1;
  useEffect(() => {
    const context = ref.current?.getContext("2d");
    if (!context || !loud) return;
    const { height } = context.canvas;
    context.clearRect(0, 0, bars, height);
    context.fillStyle = "#ffffff";
    for (let x = 0; x < bars; x++) {
      const first = Math.floor((x * clip.length) / bars);
      const last = Math.max(first + 1, Math.floor(((x + 1) * clip.length) / bars));
      let top = 0;
      for (let n = first; n < last; n++) top = Math.max(top, (loud[sourceFrame(clip.in + n, clip.speed)] ?? 0) * line.curve[n + clip.start - line.first]);
      const h = Math.max(1, Math.min(1, (top / 255) * raise) * height);
      context.fillRect(x, (height - h) / 2, 1, h);
    }
  }, [loud, line, clip.in, clip.length, clip.speed, raise, bars]);
  return <canvas ref={ref} className="waveform" width={bars} height={28} aria-hidden />;
}

/** Where a volume of 0 to 2 sits on a clip, in percent from its top. */
const height = (volume: number) => 88 - volume * VOLUME_SCALE;

/** The volume line, its points, and the two fade corners. The same things can be set in Clip settings, for the keyboard. */
function SoundHandles({ clip, zoom, selected, locked, joined }: { clip: Clip; zoom: number; selected: boolean; locked: boolean; joined: [Join, Join] }) {
  const { point } = useEditor();
  // A crossfade takes the place of the fade on that side.
  const [fadesIn, fadesOut] = joined.map((j) => j.before + j.after === 0);
  const end = clip.in + clip.length;
  const seen = clip.points.filter((p) => p.at >= clip.in && p.at <= end);
  const line = [{ at: clip.in, volume: levelAt(clip.points, clip.in) }, ...seen, { at: end, volume: levelAt(clip.points, end) }];
  const wide = clip.length * zoom;
  return (
    <>
      <svg className="lines" viewBox={`0 0 ${clip.length} 100`} preserveAspectRatio="none" aria-hidden>
        {fadesIn && clip.fadeIn > 0 && <polygon points={`0,0 ${clip.fadeIn},0 0,100`} />}
        {fadesOut && clip.fadeOut > 0 && <polygon points={`${clip.length},0 ${clip.length - clip.fadeOut},0 ${clip.length},100`} />}
        {(selected || clip.points.length > 0) && <polyline points={line.map((p) => `${p.at - clip.in},${height(p.volume)}`).join(" ")} vectorEffect="non-scaling-stroke" />}
      </svg>
      {!locked && seen.map((p) => <span key={p.at} className={"point" + (point?.clip === clip.id && point.at === p.at ? " chosen" : "")} data-point={p.at} title={`Volume ${Math.round(p.volume * 100)}%. Drag to change it. Click it and press Delete to remove it.`} style={{ left: (p.at - clip.in) * zoom, top: `${height(p.volume)}%` }} />)}
      {!locked && wide > 60 && (
        <>
          {fadesIn && <span className="fade" data-fade="in" title="Fade in: drag to the right" style={{ left: Math.max(12, Math.min(wide - 34, clip.fadeIn * zoom)) }} />}
          {fadesOut && <span className="fade" data-fade="out" title="Fade out: drag to the left" style={{ right: Math.max(12, Math.min(wide - 34, clip.fadeOut * zoom)) }} />}
        </>
      )}
    </>
  );
}
