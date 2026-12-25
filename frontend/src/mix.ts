/**
 * How loud every sound is at every moment: speed, fades, crossfades, volume points and ducking.
 *
 * backend/mix.py has the same sums for the export. tests/e2e/random.spec.ts checks that both give the same answer.
 * Everything is worked out at the borders between frames, with straight lines in between.
 */
import { clipEnd, isSound, totalFrames, type Clip, type Media, type Project, type VolumePoint } from "./project";

const DUCK_BEFORE = 6; // Music starts to go down this many frames before a voice, so the first word is clear.
const DUCK_AFTER = 15; // And takes this long to come back.
const QUIET = 0.1; // Below this part of a voice file's loud moments, nobody is speaking.

/** Speeds are whole percents, so that no rounding can creep in. */
export const percent = (speed: number) => Math.floor(speed * 100 + 0.5);
/** Which frame of the file is heard or seen at a frame of the faster or slower version of it. */
export const sourceFrame = (frame: number, speed: number) => Math.floor((frame * percent(speed)) / 100);
/** How many frames a file has at this speed. */
export const stretched = (frames: number, speed: number) => Math.ceil((frames * 100) / percent(speed));

/** Each sound clip's steady loudness: its own volume, its track's volume, mute and solo. */
export function audible(project: Project): Map<string, number> {
  const tracks = project.tracks.filter(isSound);
  const solo = tracks.some((t) => t.solo);
  return new Map(tracks.flatMap((t) => t.clips.map((c) => [c.id, t.muted || c.muted || (solo && !t.solo) ? 0 : t.volume * c.volume] as const)));
}

export interface Join { before: number; after: number; same: boolean }
const NO_JOIN: Join = { before: 0, after: 0, same: false };

const evened = (clip: Clip) => JSON.stringify(clip.even && Object.entries(clip.even).sort());

/** Spare sound beyond a cut: how far the right clip can start early, and how far the left one can go on. */
export function spare(left: Clip, right: Clip, media: Media | undefined): { head: number; tail: number } {
  const beyond = stretched(media?.audioFrames ?? 0, left.speed) - left.in - left.length;
  return { head: Math.min(right.in, left.length), tail: Math.min(Math.max(0, beyond), right.length) };
}

/** The crossfade between two clips that touch: frames before the cut and after it. `same`: one sound that was cut in two. */
export function join(left: Clip | undefined, right: Clip | undefined, media: Map<string, Media>): Join {
  if (!left || !right || !right.crossfade || clipEnd(left) !== right.start) return NO_JOIN;
  const { head, tail } = spare(left, right, media.get(left.mediaId));
  const before = Math.min(head, Math.max(Math.ceil(right.crossfade / 2), right.crossfade - tail));
  const after = Math.min(tail, right.crossfade - before);
  if (before + after < 2) return NO_JOIN;
  const same = left.mediaId === right.mediaId && left.speed === right.speed && evened(left) === evened(right) && left.in + left.length === right.in;
  return { before, after, same };
}

/** The volume line at one place. It is flat before the first point and after the last. */
export function levelAt(points: VolumePoint[], at: number): number {
  if (!points.length) return 1;
  const next = points.findIndex((p) => p.at > at);
  if (next === 0) return points[0].volume;
  if (next < 0) return points.at(-1)!.volume;
  const a = points[next - 1], b = points[next];
  return a.volume + ((b.volume - a.volume) * (at - a.at)) / (b.at - a.at);
}

export type Peaks = (mediaId: string) => Uint8Array | null | undefined;
const limits = new WeakMap<Uint8Array, number>();
function quietLimit(loud: Uint8Array): number {
  let limit = limits.get(loud);
  if (limit === undefined) limits.set(loud, (limit = Math.max(3, Uint8Array.from(loud).sort()[Math.floor(0.98 * (loud.length - 1))] * QUIET)));
  return limit;
}

/** The stretches of the timeline where someone speaks on a Voice track. Short pauses count as speaking. */
export function talking(project: Project, peaks: Peaks): [number, number][] {
  const gains = audible(project);
  const active = new Uint8Array(totalFrames(project));
  for (const track of project.tracks) for (const clip of track.kind === "voice" ? track.clips : []) {
    const loud = peaks(clip.mediaId);
    if (!gains.get(clip.id) || !loud?.length) continue;
    const limit = quietLimit(loud);
    for (let n = 0; n < clip.length; n++) if ((loud[sourceFrame(clip.in + n, clip.speed)] ?? 0) >= limit) active[clip.start + n] = 1;
  }
  const found: [number, number][] = [];
  for (let n = 0; n < active.length; n++) {
    if (!active[n]) continue;
    const first = n;
    while (active[n]) n++;
    const last = found.at(-1);
    if (last && first - last[1] <= DUCK_BEFORE + DUCK_AFTER) last[1] = n;
    else found.push([first, n]);
  }
  return found;
}

/** 0 where music plays normally, 1 where it is fully lowered. One value for each frame border. */
function ducking(project: Project, peaks: Peaks): Float64Array {
  const total = totalFrames(project);
  const amount = new Float64Array(total + 1);
  for (const [first, last] of talking(project, peaks))
    for (let n = Math.max(0, first - DUCK_BEFORE); n <= Math.min(total, last + DUCK_AFTER); n++)
      amount[n] = Math.max(amount[n], Math.min(1, (n - (first - DUCK_BEFORE)) / DUCK_BEFORE, 1 - (n - last) / DUCK_AFTER));
  return amount;
}

/** The first frame where a clip is heard, and its loudness at every frame border from there on. */
export interface Shape { first: number; curve: Float32Array }

const between = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number, straight = false) => (straight ? between(x) : Math.sin((between(x) * Math.PI) / 2));

export function shapes(project: Project, peaks: Peaks): Map<string, Shape> {
  const media = new Map(project.media.map((m) => [m.id, m]));
  const lowered = project.tracks.some((t) => t.duck && t.kind === "audio") ? ducking(project, peaks) : null;
  const found = new Map<string, Shape>();
  for (const track of project.tracks.filter(isSound)) track.clips.forEach((clip, n) => {
    const into = join(track.clips[n - 1], clip, media), out = join(clip, track.clips[n + 1], media);
    const end = clipEnd(clip), first = clip.start - into.before;
    const duck = track.kind === "audio" && track.duck ? lowered : null;
    const curve = Float32Array.from({ length: end + out.after - first + 1 }, (_, i) => {
      const f = first + i;
      let loud = levelAt(clip.points, f - clip.start + clip.in);
      if (into.before + into.after) loud *= ease(i / (into.before + into.after), into.same);
      else if (clip.fadeIn) loud *= ease((f - clip.start) / clip.fadeIn);
      if (out.before + out.after) loud *= ease((end + out.after - f) / (out.before + out.after), out.same);
      else if (clip.fadeOut) loud *= ease((end - f) / clip.fadeOut);
      return duck ? loud * (1 - track.duckAmount * duck[f]) : loud;
    });
    found.set(clip.id, { first, curve });
  });
  return found;
}
