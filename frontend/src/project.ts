/** The project file's shape. The server (backend/projects.py) checks the same shape when saving. */

/** Positions and lengths are whole project frames, 30 each second. Never seconds, so nothing can drift. */
export const FPS = 30;

export interface Media {
  id: string; name: string; kind: "video" | "audio" | "image";
  path: string; pathKind: "relative" | "absolute";
  width: number; height: number;
  /** How many frames of picture and of sound the file has. */
  frames: number; audioFrames: number;
  alpha: boolean;
}

export type Fit = "fit" | "fill" | "blur";

/** `at` counts like the clip's `in`, from the start of the file. So trimming a clip moves no points. */
export interface VolumePoint { at: number; volume: number }

/** What FFmpeg measured in the whole file, and the loudness to bring it to. */
export interface Evened {
  target: number; peak: number; range: number;
  measured: number; measuredPeak: number; measuredRange: number; measuredThreshold: number; offset: number;
}

export interface Clip {
  id: string; mediaId: string;
  start: number; length: number;
  /** Where in the file the clip begins. */
  in: number;
  volume: number; muted: boolean; fit: Fit;
  /** 0.25 to 4. The clip's length, `in`, points and fades count frames as they are heard, so after the speed change. */
  speed: number;
  fadeIn: number; fadeOut: number;
  /** Frames of crossfade wanted with the clip just before this one, if they touch. */
  crossfade: number;
  points: VolumePoint[];
  even: Evened | null;
  /** A video and its own sound share a link, and move together. */
  link: string | null;
}

export type TrackKind = "captions" | "video" | "voice" | "audio";

export interface Track {
  id: string; kind: TrackKind; name: string; clips: Clip[];
  muted: boolean; solo: boolean; hidden: boolean; locked: boolean; volume: number;
  /** For Audio tracks: go down by this much (0 to 1) while a Voice track is heard. */
  duck: boolean; duckAmount: number;
}

export interface Marker { id: string; frame: number; note: string }

export interface Project {
  id: string; name: string;
  canvas: { width: number; height: number; frameRate: number };
  media: Media[]; tracks: Track[]; markers: Marker[];
  // The server owns the other fields (version, dates). They are passed back untouched.
  [other: string]: unknown;
}

export const MAX_NAME = 80;

/** Same rule as the server: no extra spaces, 1 to 80 characters. Returns null if the name cannot be used. */
export function cleanName(name: string): string | null {
  const clean = name.trim().replace(/\s+/g, " ");
  return clean && [...clean].length <= MAX_NAME ? clean : null;
}

export const newId = () => crypto.randomUUID().slice(0, 13);
export const clipEnd = (clip: Clip) => clip.start + clip.length;
export const isSound = (track: Track) => track.kind === "voice" || track.kind === "audio";
export const findMedia = (project: Project, id: string) => project.media.find((m) => m.id === id);
export const totalFrames = (project: Project | null) =>
  Math.max(0, ...(project?.tracks ?? []).flatMap((t) => t.clips.map(clipEnd)));

/** 75 frames is "0:02.5"; with frames, "0:02:15" means 2 seconds and 15 frames. */
export function timeText(frame: number, withFrames = false): string {
  const seconds = Math.floor(frame / FPS);
  const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return withFrames ? `${text}:${String(frame % FPS).padStart(2, "0")}` : `${text}.${Math.floor(((frame % FPS) * 10) / FPS)}`;
}
