/**
 * The rules of editing. Each function takes a project and returns a changed copy; nothing here touches the screen.
 * Because the old project is never altered, Undo can bring it back exactly.
 *
 * Rules that always hold: clips on one track never overlap, no clip starts before 0, and no clip runs past its file.
 */
import { join, levelAt, percent, spare, stretched } from "./mix";
import { clipEnd, findMedia, FPS, isSound, newId, totalFrames, type Clip, type Media, type Project, type Track } from "./project";

/** A change that cannot be made, with the reason in plain words. */
export class Refusal extends Error {}

export interface Changed { project: Project; select: string[]; note?: string }

export const IMAGE_FRAMES = 3 * FPS;
export const NO_CONTROLS = { muted: false, solo: false, hidden: false, locked: false, volume: 1, duck: false, duckAmount: 0.7 };
const PLAIN_CLIP = { in: 0, volume: 1, muted: false, fit: "blur", link: null, speed: 1, fadeIn: 0, fadeOut: 0, crossfade: 0, points: [], even: null } as const;

const sortKind = (t: Track) => (isSound(t) ? "sound" : t.kind);
const byStart = (a: Clip, b: Clip) => a.start - b.start;

export function findClip(project: Project, id: string): { clip: Clip; track: Track } | null {
  for (const track of project.tracks) {
    const clip = track.clips.find((c) => c.id === id);
    if (clip) return { clip, track };
  }
  return null;
}

/** The given clips, plus the sounds or videos linked to them. */
export function withLinks(project: Project, ids: Iterable<string>): string[] {
  const wanted = new Set(ids);
  const all = project.tracks.flatMap((t) => t.clips);
  const links = new Set(all.filter((c) => wanted.has(c.id) && c.link).map((c) => c.link));
  return all.filter((c) => wanted.has(c.id) || (c.link && links.has(c.link))).map((c) => c.id);
}

function mapTracks(project: Project, update: (track: Track) => Track): Project {
  const tracks = project.tracks.map(update);
  return tracks.every((t, i) => t === project.tracks[i]) ? project : { ...project, tracks };
}

function mapClips(project: Project, update: (clip: Clip, track: Track) => Clip | null): Project {
  return mapTracks(project, (track) => {
    const clips = track.clips.map((c) => update(c, track));
    return clips.every((c, i) => c === track.clips[i]) ? track : { ...track, clips: clips.filter((c) => c !== null).sort(byStart) };
  });
}

function refuseLocked(project: Project, ids: Iterable<string>) {
  const wanted = new Set(ids);
  const locked = project.tracks.find((t) => t.locked && t.clips.some((c) => wanted.has(c.id)));
  if (locked) throw new Refusal(`${locked.name} is locked. Unlock it first.`);
}

/** Fills in what Round 1 projects did not have yet. The server does the same for project files. */
export const withNewFields = (project: Project): Project => ({
  ...project, tracks: project.tracks.map((t) => ({ ...NO_CONTROLS, ...t, clips: t.clips.map((c) => ({ ...PLAIN_CLIP, ...c })) })),
});

/** How many frames of the file a clip on this track may use, at its speed. Photos can be any length. */
export function sourceLength(media: Media, track: Track, speed: number): number {
  if (media.kind === "image") return Infinity;
  // A video's own sound may run as long as its pictures, with silence at the end if the sound is a little shorter.
  return stretched(isSound(track) ? Math.max(media.audioFrames, media.kind === "video" ? media.frames : 0) : media.frames, speed);
}

// ---- Finding room ----

interface Piece { clip: Clip; trackId: string }

const isFree = (track: Track, start: number, length: number, ignore: Set<string>) =>
  start >= 0 && !track.clips.some((c) => !ignore.has(c.id) && start < clipEnd(c) && c.start < start + length);

/** How far to shift a group so that every piece lands in free space, as close as possible to where it was wanted. */
function findRoom(project: Project, pieces: Piece[], wanted: number, onlyLater = false): number {
  const moving = new Set(pieces.map((p) => p.clip.id));
  const track = (id: string) => project.tracks.find((t) => t.id === id)!;
  const options = new Set([wanted, -Math.min(...pieces.map((p) => p.clip.start))]);
  for (const { clip, trackId } of pieces) for (const other of track(trackId).clips) if (!moving.has(other.id)) {
    options.add(clipEnd(other) - clip.start);
    options.add(other.start - clipEnd(clip));
  }
  const fits = (shift: number) => pieces.every(({ clip, trackId }) => isFree(track(trackId), clip.start + shift, clip.length, moving));
  return [...options].filter((shift) => (!onlyLater || shift >= wanted) && fits(shift))
    .reduce((best, shift) => (Math.abs(shift - wanted) < Math.abs(best - wanted) ? shift : best), Infinity);
}

/** Puts pieces on their tracks, all shifted by the same amount. */
function put(project: Project, pieces: Piece[], shift: number): Project {
  const moving = new Set(pieces.map((p) => p.clip.id));
  return mapTracks(project, (track) => {
    const arriving = pieces.filter((p) => p.trackId === track.id).map(({ clip }) => (shift ? { ...clip, start: clip.start + shift } : clip));
    const staying = track.clips.filter((c) => !moving.has(c.id));
    if (!arriving.length && staying.length === track.clips.length) return track;
    return { ...track, clips: [...staying, ...arriving].sort(byStart) };
  });
}

// ---- Adding ----

export function addMedia(project: Project, mediaId: string, trackId: string | null, frame: number): Changed {
  const media = findMedia(project, mediaId);
  if (!media) throw new Refusal("That file is not in this project.");
  const kinds = media.kind === "audio" ? ["audio", "voice"] : ["video"];
  const length = media.kind === "image" ? IMAGE_FRAMES : media.kind === "video" ? media.frames : media.audioFrames;
  const clip: Clip = { ...PLAIN_CLIP, points: [], id: newId(), mediaId, start: frame, length };

  let track: Track | undefined;
  if (trackId) {
    track = project.tracks.find((t) => t.id === trackId);
    if (!track || !kinds.includes(track.kind))
      throw new Refusal(media.kind === "audio" ? "Sounds go on a Voice or Audio track." : "Videos and photos go on a Video track.");
    if (track.locked) throw new Refusal(`${track.name} is locked. Unlock it first.`);
  } else {
    const open = project.tracks.filter((t) => t.kind === kinds[0] && !t.locked);
    if (!open.length) throw new Refusal("All tracks for this kind of file are locked. Unlock one first.");
    // Videos follow each other on the first track. Sounds may overlap, so they look for a free track first.
    track = (media.kind === "audio" && open.find((t) => isFree(t, frame, length, new Set()))) || open[0];
    if (!isFree(track, frame, length, new Set())) clip.start = Math.max(0, ...track.clips.map(clipEnd));
  }
  clip.start += findRoom(project, [{ clip, trackId: track.id }], 0);
  const pieces: Piece[] = [{ clip, trackId: track.id }];
  let note = `Added ${media.name} to ${track.name}.`;

  if (media.kind === "video" && media.audioFrames) {
    const room = project.tracks.find((t) => t.kind === "audio" && !t.locked && isFree(t, clip.start, length, new Set()));
    if (room) {
      clip.link = newId();
      pieces.push({ clip: { ...clip, id: newId() }, trackId: room.id });
      note = `Added ${media.name} to ${track.name}, with its sound on ${room.name}.`;
    } else {
      note = `Added ${media.name} without its sound, because no Audio track is free there.`;
    }
  }
  if (track.kind === "video") {
    const inFront = project.tracks.slice(project.tracks.indexOf(track) + 1)
      .find((t) => t.kind === "video" && !t.hidden && !isFree(t, clip.start, length, new Set()));
    if (inFront) note += ` ${inFront.name} is in front of it.`;
  }
  return { project: put(project, pieces, 0), select: pieces.map((p) => p.clip.id), note };
}

// ---- Moving and trimming ----

/** rows: how many tracks down (or up, if negative) the clips in `ids` go. Linked partners stay on their own track. */
export function moveClips(project: Project, ids: string[], frames: number, rows = 0): Changed {
  const group = withLinks(project, ids);
  refuseLocked(project, group);
  // Only the kind of clip that was grabbed changes track. Its linked partner only moves in time.
  const lead = findClip(project, ids[0]);
  const chosen = new Set(ids);
  const pieces = group.map((id): Piece => {
    const { clip, track } = findClip(project, id)!;
    if (!rows || !lead || !chosen.has(id) || sortKind(track) !== sortKind(lead.track)) return { clip, trackId: track.id };
    const same = project.tracks.filter((t) => sortKind(t) === sortKind(track));
    const target = same[same.indexOf(track) + rows];
    if (!target) throw new Refusal("There is no track there for this kind of clip.");
    if (target.locked) throw new Refusal(`${target.name} is locked. Unlock it first.`);
    return { clip, trackId: target.id };
  });
  if (!pieces.length) return { project, select: ids };
  // One chosen clip may land on the track of another one that stays, such as a video's own sound.
  if (pieces.some((a) => pieces.some((b) => a !== b && a.trackId === b.trackId && a.clip.start < clipEnd(b.clip) && b.clip.start < clipEnd(a.clip))))
    throw new Refusal("Two of these clips would land on top of each other. Move them one at a time.");
  const shift = findRoom(project, pieces, frames);
  if (shift === Infinity) throw new Refusal("There is no room for that there.");
  if (!shift && pieces.every((p) => findClip(project, p.clip.id)!.track.id === p.trackId)) return { project, select: group };
  return { project: put(project, pieces, shift), select: group };
}

/** Moves one edge of a clip. Its linked partner is trimmed too if their edges are at the same place. */
export function trimClip(project: Project, id: string, edge: "start" | "end", frames: number): Changed {
  const found = findClip(project, id);
  if (!found) return { project, select: [] };
  const at = (c: Clip) => (edge === "start" ? c.start : clipEnd(c));
  const group = withLinks(project, [id]);
  const trimmed = group.filter((other) => at(findClip(project, other)!.clip) === at(found.clip));
  refuseLocked(project, trimmed);
  let least = -Infinity, most = Infinity;
  for (const other of trimmed) {
    const { clip, track } = findClip(project, other)!;
    const index = track.clips.indexOf(clip);
    const media = findMedia(project, clip.mediaId)!;
    if (edge === "start") {
      const before = index ? clipEnd(track.clips[index - 1]) : 0;
      least = Math.max(least, before - clip.start, media.kind === "image" ? -Infinity : -clip.in);
      most = Math.min(most, clip.length - 1);
    } else {
      least = Math.max(least, 1 - clip.length);
      most = Math.min(most, (track.clips[index + 1]?.start ?? Infinity) - clipEnd(clip), sourceLength(media, track, clip.speed) - clip.in - clip.length);
    }
  }
  const by = Math.max(least, Math.min(most, frames));
  if (!by) return { project, select: group };
  const changed = new Set(trimmed);
  return {
    select: group,
    project: mapClips(project, (clip) => {
      if (!changed.has(clip.id)) return clip;
      if (edge === "end") return { ...clip, length: clip.length + by };
      const image = findMedia(project, clip.mediaId)!.kind === "image";
      return { ...clip, start: clip.start + by, length: clip.length - by, in: image ? 0 : clip.in + by };
    }),
  };
}

// ---- Cutting up ----

const crosses = (clip: Clip, frame: number) => clip.start < frame && frame < clipEnd(clip);

/** Splits the selected clips at a frame. With nothing selected, splits everything there. */
export function splitClips(project: Project, selected: string[], frame: number): Changed {
  const under = project.tracks.filter((t) => !t.locked).flatMap((t) => t.clips).filter((c) => crosses(c, frame)).map((c) => c.id);
  const wanted = selected.filter((id) => { const f = findClip(project, id); return f && crosses(f.clip, frame); });
  if (selected.length && !wanted.length) throw new Refusal("The playhead is not over the selected clip. Move it there, or press Esc to split without selecting.");
  const ids = new Set((wanted.length ? withLinks(project, wanted) : under).filter((id) => crosses(findClip(project, id)!.clip, frame)));
  if (!ids.size) throw new Refusal("Move the playhead over a clip first. Then split.");
  refuseLocked(project, ids);
  const links = new Map<string, string>();
  const select: string[] = [];
  const next = mapTracks(project, (track) => {
    if (!track.clips.some((c) => ids.has(c.id))) return track;
    return {
      ...track,
      clips: track.clips.flatMap((clip) => {
        if (!ids.has(clip.id)) return [clip];
        const first = frame - clip.start;
        if (clip.link && !links.has(clip.link)) links.set(clip.link, newId());
        const image = findMedia(project, clip.mediaId)!.kind === "image";
        const second: Clip = {
          ...clip, id: newId(), start: frame, length: clip.length - first, in: image ? 0 : clip.in + first,
          link: clip.link && links.get(clip.link)!, fadeIn: 0, crossfade: 0,
        };
        select.push(second.id);
        return [{ ...clip, length: first, fadeOut: 0 }, second].map(withOwnPoints);
      }),
    };
  });
  return { project: next, select };
}

export function deleteClips(project: Project, ids: string[]): Changed {
  const gone = new Set(withLinks(project, ids));
  refuseLocked(project, gone);
  return { project: mapClips(project, (clip) => (gone.has(clip.id) ? null : clip)), select: [] };
}

/** Deletes, then pulls later clips on the same tracks back to close the hole. Linked partners move along. */
export function deleteAndClose(project: Project, ids: string[]): Changed {
  const gone = new Set(withLinks(project, ids));
  refuseLocked(project, gone);
  const pull = new Map<string, number>();
  for (const track of project.tracks) {
    let closed = 0;
    for (const clip of track.clips) {
      if (gone.has(clip.id)) closed += clip.length;
      else if (closed) pull.set(clip.id, closed);
    }
  }
  return pullBack(project, gone, pull);
}

/** The empty stretch around a frame on a track. Null if a clip is there, or if nothing follows it. */
export function findGap(project: Project, trackId: string, frame: number): { start: number; length: number } | null {
  const clips = project.tracks.find((t) => t.id === trackId)?.clips ?? [];
  const next = clips.find((c) => c.start > frame);
  if (!next || clips.some((c) => c.start <= frame && frame < clipEnd(c))) return null;
  const start = Math.max(0, ...clips.filter((c) => clipEnd(c) <= frame).map(clipEnd));
  return { start, length: next.start - start };
}

/** Pulls everything after a gap back to close it. */
export function closeGap(project: Project, trackId: string, frame: number): Changed {
  const gap = findGap(project, trackId, frame);
  if (!gap) return { project, select: [] };
  const later = project.tracks.find((t) => t.id === trackId)!.clips.filter((c) => c.start > frame);
  return pullBack(project, new Set(), new Map(later.map((c) => [c.id, gap.length])));
}

/** Removes some clips and moves others earlier, together with their linked partners. */
function pullBack(project: Project, gone: Set<string>, pull: Map<string, number>): Changed {
  for (const [id, by] of [...pull]) for (const partner of withLinks(project, [id])) pull.set(partner, Math.max(by, pull.get(partner) ?? 0));
  for (const [id, by] of [...pull]) for (const partner of withLinks(project, [id])) pull.set(partner, Math.max(by, pull.get(partner) ?? 0));
  refuseLocked(project, pull.keys());
  const next = mapClips(project, (clip) => {
    if (gone.has(clip.id)) return null;
    const by = pull.get(clip.id);
    return by ? { ...clip, start: clip.start - by } : clip;
  });
  if (!followsRules(next)) throw new Refusal("The gap cannot be closed, because a linked clip on another track is in the way. Use Delete instead.");
  return { project: next, select: [] };
}

/** True if the rules at the top of this file hold. */
export function followsRules(project: Project): boolean {
  return project.tracks.every((track) => {
    let end = 0;
    return track.clips.every((clip) => {
      const media = findMedia(project, clip.mediaId);
      const fine = !!media && clip.start >= end && clip.length >= 1 && clip.in >= 0 && clip.in + clip.length <= sourceLength(media, track, clip.speed)
        && (media.kind !== "image" || clip.speed === 1);
      end = clipEnd(clip);
      return fine;
    });
  });
}

// ---- Copying ----

export type Clipboard = Piece[];

export const copyClips = (project: Project, ids: string[]): Clipboard =>
  withLinks(project, ids).map((id) => { const { clip, track } = findClip(project, id)!; return { clip, trackId: track.id }; });

function putCopies(project: Project, pieces: Clipboard, wantedStart: number, onlyLater: boolean): Changed {
  if (pieces.some((p) => !findMedia(project, p.clip.mediaId))) throw new Refusal("The copied clip's file is no longer in this project.");
  const locked = project.tracks.find((t) => t.locked && pieces.some((p) => p.trackId === t.id));
  if (locked) throw new Refusal(`${locked.name} is locked. Unlock it first.`);
  const links = new Map<string, string>();
  const copies = pieces.map(({ clip, trackId }): Piece => {
    if (clip.link && !links.has(clip.link)) links.set(clip.link, newId());
    return { trackId, clip: { ...clip, id: newId(), crossfade: 0, link: clip.link && links.get(clip.link)! } };
  });
  const from = Math.min(...copies.map((p) => p.clip.start));
  const shift = findRoom(project, copies, wantedStart - from, onlyLater);
  return { project: put(project, copies, shift), select: copies.map((p) => p.clip.id) };
}

export const pasteClips = (project: Project, clipboard: Clipboard, frame: number) => putCopies(project, clipboard, frame, false);

export function duplicateClips(project: Project, ids: string[]): Changed {
  const pieces = copyClips(project, ids);
  return putCopies(project, pieces, Math.max(...pieces.map((p) => clipEnd(p.clip))), true);
}

// ---- Settings of clips, tracks and markers ----

export function changeClips(project: Project, ids: string[], change: Partial<Pick<Clip, "volume" | "muted" | "fit" | "link" | "even">>): Project {
  const wanted = new Set(ids);
  refuseLocked(project, wanted);
  const same = (clip: Clip) => Object.entries(change).every(([key, value]) => clip[key as keyof Clip] === value);
  return mapClips(project, (clip) => (wanted.has(clip.id) && !same(clip) ? { ...clip, ...change } : clip));
}

// ---- Sound: speed, fades, crossfades and volume points ----

/** After a split, each half keeps only its own points, with one at the cut so that the line stays exactly the same. */
function withOwnPoints(clip: Clip): Clip {
  const { points } = clip, from = clip.in, to = clip.in + clip.length;
  if (points.every((p) => p.at >= from && p.at <= to)) return clip;
  const own = points.filter((p) => p.at >= from && p.at <= to);
  if (points[0].at < from && own[0]?.at !== from) own.unshift({ at: from, volume: levelAt(points, from) });
  if (points.at(-1)!.at > to && own.at(-1)?.at !== to) own.push({ at: to, volume: levelAt(points, to) });
  return { ...clip, points: own };
}

/** Changes the speed of clips. If they get longer, later clips move right to make room. */
export function changeSpeed(project: Project, ids: string[], speed: number): Changed {
  const group = withLinks(project, ids).filter((id) => findMedia(project, findClip(project, id)!.clip.mediaId)?.kind !== "image");
  if (!group.length) throw new Refusal("A photo has no speed. Drag its edge to change how long it shows.");
  refuseLocked(project, group);
  const wanted = Math.max(0.25, Math.min(4, percent(speed) / 100));
  const changed = new Map<string, Clip>();
  // A video and its sound that were equally long stay equally long.
  const shortest = new Map<string, number>();
  for (const id of group) {
    const { clip, track } = findClip(project, id)!;
    const scale = (frames: number) => Math.round((frames * percent(clip.speed)) / percent(wanted));
    const limit = sourceLength(findMedia(project, clip.mediaId)!, track, wanted);
    const from = Math.min(scale(clip.in), limit - 1);
    const length = Math.max(1, Math.min(scale(clip.length), limit - from));
    const twin = `${clip.link ?? id} ${clip.in} ${clip.length}`;
    shortest.set(twin, Math.min(length, shortest.get(twin) ?? Infinity));
    const points = clip.points.map((p) => ({ ...p, at: scale(p.at) })).filter((p, n, all) => p.at !== all[n - 1]?.at);
    changed.set(id, { ...clip, speed: wanted, in: from, points });
  }
  if (group.every((id) => findClip(project, id)!.clip.speed === wanted)) return { project, select: ids };
  const next = mapClips(project, (clip) => {
    const now = changed.get(clip.id);
    return now ? { ...now, length: shortest.get(`${clip.link ?? clip.id} ${clip.in} ${clip.length}`)! } : clip;
  });
  const made = makeRoom(next);
  return { project: made, select: ids, note: `Speed ${speedText(wanted)}.${made !== next ? " Later clips moved right to make room." : ""}` };
}

export const speedText = (speed: number) => `${Number(speed.toFixed(2))}x`;

/** Pushes clips right until none overlap. Linked partners move along. */
function makeRoom(project: Project): Project {
  let next = project;
  for (let tries = 0; tries < 2000; tries++) {
    let push: { id: string; by: number } | null = null;
    for (const track of next.tracks) for (let n = 1; n < track.clips.length && !push; n++) {
      const by = clipEnd(track.clips[n - 1]) - track.clips[n].start;
      if (by > 0) push = { id: track.clips[n].id, by };
    }
    if (!push) return next;
    const { by } = push, along = new Set(withLinks(next, [push.id]));
    refuseLocked(next, along);
    next = mapClips(next, (clip) => (along.has(clip.id) ? { ...clip, start: clip.start + by } : clip));
  }
  throw new Refusal("There is no room for a longer clip here, because later clips are linked in a different order. Move them first.");
}

/** Fades of one clip together are never longer than the clip. */
export function changeFade(project: Project, ids: string[], edge: "in" | "out", frames: number): Project {
  const wanted = new Set(ids);
  refuseLocked(project, wanted);
  return mapClips(project, (clip, track) => {
    if (!wanted.has(clip.id) || !isSound(track)) return clip;
    const [mine, other] = edge === "in" ? (["fadeIn", "fadeOut"] as const) : (["fadeOut", "fadeIn"] as const);
    const now = Math.max(0, Math.min(Math.round(frames), clip.length - clip[other]));
    return now === clip[mine] ? clip : { ...clip, [mine]: now };
  });
}

/** The sound clips that touch a clip: the pair before it and the pair after it. */
export function neighbours(project: Project, id: string): { left: Clip; right: Clip }[] {
  const found = findClip(project, id);
  if (!found || !isSound(found.track)) return [];
  const { clips } = found.track, n = clips.indexOf(found.clip);
  return [[clips[n - 1], clips[n]], [clips[n], clips[n + 1]]]
    .filter(([a, b]) => a && b && clipEnd(a) === b.start).map(([left, right]) => ({ left, right }));
}

/** How much the second clip would have to start earlier, because there is no spare sound around the cut. */
const missing = (project: Project, left: Clip, right: Clip, frames: number) => {
  const { head, tail } = spare(left, right, findMedia(project, left.mediaId));
  return Math.max(0, frames - head - tail);
};

/** The longest crossfade two touching clips can have. */
export function longestCrossfade(project: Project, left: Clip, right: Clip): number {
  const { head, tail } = spare(left, right, findMedia(project, left.mediaId));
  return Math.min(5 * FPS, right.link ? head + tail : Math.max(head + tail, Math.min(left.length, right.length - 1)));
}

/** Blends a clip with the one before it. Without spare sound to blend, the clip (and those that touch it) starts earlier. */
export function changeCrossfade(project: Project, id: string, frames: number): Changed {
  const pair = neighbours(project, id).find((p) => p.right.id === id);
  if (!pair) throw new Refusal("A crossfade needs two sound clips that touch.");
  const { left, right } = pair, { track } = findClip(project, id)!;
  refuseLocked(project, [id]);
  const most = longestCrossfade(project, left, right);
  const wanted = Math.max(0, Math.min(Math.round(frames), most));
  if (frames > 0 && most < 2) throw new Refusal("There is no spare sound around this cut to blend. Trim the end of the first clip or the start of the second one a little.");
  const early = missing(project, left, right, wanted);
  if (!early) return { project: mapClips(project, (c) => (c.id === id && c.crossfade !== wanted ? { ...c, crossfade: wanted } : c)), select: [id] };
  const along = new Set<string>();
  for (let n = track.clips.indexOf(right) + 1; n < track.clips.length && !track.clips[n].link && clipEnd(track.clips[n - 1]) === track.clips[n].start; n++)
    along.add(track.clips[n].id);
  return {
    select: [id],
    note: `Crossfade ${(wanted / FPS).toFixed(1)} s. The second clip now starts ${(early / FPS).toFixed(1)} s earlier, so that the sounds can overlap.`,
    project: mapClips(project, (c) =>
      c.id === id ? { ...c, crossfade: wanted, in: c.in + early, length: c.length - early }
      : along.has(c.id) ? { ...c, start: c.start - early } : c),
  };
}

const MOST_POINTS = 500;
/** Adds a point to the volume line, or moves the one that is already there. `at` counts like the clip's `in`. */
export function putPoint(project: Project, id: string, at: number, volume: number, from: number | null = null): Project {
  refuseLocked(project, [id]);
  return mapClips(project, (clip, track) => {
    if (clip.id !== id) return clip;
    if (!isSound(track)) throw new Refusal("Volume points go on sound clips.");
    const others = clip.points.filter((p) => p.at !== from);
    if (others.length >= MOST_POINTS) throw new Refusal("This clip has as many volume points as it can hold.");
    // A moved point stays between its neighbours.
    const before = from === null ? undefined : others.findLast((p) => p.at < from), after = from === null ? undefined : others.find((p) => p.at > from);
    const place = Math.round(Math.max(clip.in, (before?.at ?? -1) + 1, Math.min(at, clip.in + clip.length, (after?.at ?? Infinity) - 1)));
    const point = { at: place, volume: Math.round(Math.max(0, Math.min(2, volume)) * 100) / 100 };
    const points = [...others.filter((p) => p.at !== place), point].sort((a, b) => a.at - b.at);
    return JSON.stringify(points) === JSON.stringify(clip.points) ? clip : { ...clip, points };
  });
}

/** Removes one point, or all of them. */
export function removePoints(project: Project, id: string, at: number | null = null): Project {
  refuseLocked(project, [id]);
  return mapClips(project, (clip) => {
    if (clip.id !== id) return clip;
    const points = at === null ? [] : clip.points.filter((p) => p.at !== at);
    return points.length === clip.points.length ? clip : { ...clip, points };
  });
}

/**
 * Tidies up after every edit: a crossfade ends when its two clips no longer touch, and fades fit inside their clip.
 * Returns the same project if there was nothing to tidy.
 */
export function settle(project: Project): Project {
  const media = new Map(project.media.map((m) => [m.id, m]));
  return mapClips(project, (clip, track) => {
    if (!clip.crossfade && clip.fadeIn + clip.fadeOut <= clip.length) return clip;
    const left = track.clips[track.clips.indexOf(clip) - 1];
    const crossfade = clip.crossfade && isSound(track) && join(left, clip, media).before + join(left, clip, media).after ? clip.crossfade : 0;
    const fadeIn = Math.min(clip.fadeIn, clip.length), fadeOut = Math.min(clip.fadeOut, clip.length - fadeIn);
    return crossfade === clip.crossfade && fadeIn === clip.fadeIn && fadeOut === clip.fadeOut ? clip : { ...clip, crossfade, fadeIn, fadeOut };
  });
}

export function changeTrack(project: Project, id: string, change: Partial<Omit<Track, "id" | "kind" | "name" | "clips">>): Project {
  const same = (track: Track) => Object.entries(change).every(([key, value]) => track[key as keyof Track] === value);
  return mapTracks(project, (track) => (track.id === id && !same(track) ? { ...track, ...change } : track));
}

export function addMarker(project: Project, frame: number): { project: Project; id: string } {
  const existing = project.markers.find((m) => m.frame === frame);
  if (existing) return { project, id: existing.id };
  const marker = { id: newId(), frame, note: "" };
  return { project: { ...project, markers: [...project.markers, marker].sort((a, b) => a.frame - b.frame) }, id: marker.id };
}

// ---- Finding places ----

/** Every frame where something begins or ends, in order. */
export const cuts = (project: Project) =>
  [...new Set([0, totalFrames(project), ...project.tracks.flatMap((t) => t.clips.flatMap((c) => [c.start, clipEnd(c)]))])].sort((a, b) => a - b);

/** The nearest clip edge, marker or playhead, if one is within reach. Otherwise null. */
export function snap(project: Project, frames: number[], playhead: number | null, reach: number, ignore: Iterable<string> = []): { shift: number; at: number } | null {
  const skip = new Set(ignore);
  const targets = [
    0, ...(playhead === null ? [] : [playhead]), ...project.markers.map((m) => m.frame),
    ...project.tracks.flatMap((t) => t.clips.filter((c) => !skip.has(c.id)).flatMap((c) => [c.start, clipEnd(c)])),
  ];
  let best: { shift: number; at: number } | null = null;
  for (const frame of frames) for (const at of targets) {
    const shift = at - frame;
    if (Math.abs(shift) <= reach && (!best || Math.abs(shift) < Math.abs(best.shift))) best = { shift, at };
  }
  return best;
}
