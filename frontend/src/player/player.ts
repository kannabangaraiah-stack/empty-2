import { useSyncExternalStore } from "react";
import { clipEnd, findMedia, FPS, totalFrames, type Clip, type Media, type Project } from "../project";
import { sourceFrame } from "../mix";
import { drawPicture, type Layer } from "./draw";
import { VideoFrames } from "./frames";
import { forgetPeaks } from "./peaks";
import { Sound } from "./sound";

export type Direction = 1 | -1;

/** What has to restart playback when it changes. Volumes, fades and points are left out: those are applied while playing. */
const layoutOf = (project: Project) =>
  JSON.stringify([project.id, project.tracks.map((t) => t.clips.map((c) => [c.id, c.mediaId, c.start, c.length, c.in, c.speed, c.even, c.crossfade]))]);

const MOST_AHEAD = 60; // Pictures of a file that are made ready early. VideoFrames keeps just enough groups for this.

/**
 * Plays the timeline. Sound is the master clock: the computer's sound hardware counts samples exactly, and every
 * picture is chosen by asking "which frame is being heard right now?". So sound and picture cannot drift apart.
 */
class Player {
  frame = 0;
  playing: Direction | 0 = 0;
  private project: Project | null = null;
  private layout = "";
  private canvas: HTMLCanvasElement | null = null;
  private videos = new Map<string, VideoFrames>(); // One per clip, because two clips can show different parts of one file.
  private images = new Map<string, Promise<ImageBitmap | null>>();
  private readyImages = new Map<string, ImageBitmap>();
  private sound: Sound | null = null;
  private run = 0;
  private drawing = 0;
  private tidied = 0;
  private listeners = new Set<() => void>();
  /** For tests: called with the frame number just after a complete picture is drawn. */
  onDrawn: ((frame: number) => void) | null = null;

  subscribe = (tell: () => void) => { this.listeners.add(tell); return () => { this.listeners.delete(tell); }; };
  private tell() { this.listeners.forEach((l) => l()); }

  /** The loudest left or right sample since Play was pressed. Above 1 it does not fit in a sound file. */
  loudest = 0;
  private deafUntil = 0;
  /** After turning down. The meter still hears a little of the old, loud sound, which must not count. */
  forgetLoudest() { this.loudest = 0; this.deafUntil = performance.now() + 250; }
  /** How loud it is right now, for the level meter. */
  levels(): number[] {
    if (this.playing !== 1 || !this.sound) return [0, 0];
    const now = this.sound.levels();
    if (performance.now() > this.deafUntil) this.loudest = Math.max(this.loudest, ...now);
    return now;
  }
  private mix = () => (this.sound ??= new Sound(this.address, (id) => `/api/projects/${encodeURIComponent(this.folder)}/sound/${id}`));

  private address = (mediaId: string) => `/api/projects/${encodeURIComponent(this.folder)}/preview/${mediaId}`;
  private folder = "";

  setCanvas(canvas: HTMLCanvasElement | null) { this.canvas = canvas; void this.show(); }

  /** Called after every change to the project. */
  setProject(project: Project | null, folder: string | null) {
    if (project === this.project && (folder ?? "") === this.folder) return;
    const changedFile = project?.id !== this.project?.id || folder !== this.folder;
    this.project = project;
    this.folder = folder ?? "";
    if (changedFile) {
      this.pause();
      this.videos.forEach((v) => v.close());
      this.videos.clear();
      this.images.clear();
      this.readyImages.forEach((i) => i.close());
      this.readyImages.clear();
      this.frame = 0;
      this.canvas?.getContext("2d")?.reset(); // The old project's picture must not stay.
      this.tell();
    }
    const layout = project ? layoutOf(project) : "";
    const moved = layout !== this.layout;
    this.layout = layout;
    if (project) {
      const kept = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      for (const [id, video] of this.videos) if (!kept.has(id)) { video.close(); this.videos.delete(id); }
      const end = totalFrames(project);
      if (this.frame > end) this.seek(end);
      if (this.playing === 1 && !moved) this.sound?.update(project);
      else if (this.playing === 1) void this.play(1);
      else if (moved && this.sound) void this.sound.prepare(project);
    }
    if (!this.playing) void this.show();
  }

  /** A preview copy was remade, so what was loaded from it is out of date. */
  forget(mediaId: string) {
    for (const track of this.project?.tracks ?? []) for (const clip of track.clips)
      if (clip.mediaId === mediaId) { this.videos.get(clip.id)?.close(); this.videos.delete(clip.id); }
    this.images.delete(mediaId);
    this.readyImages.get(mediaId)?.close();
    this.readyImages.delete(mediaId);
    this.sound?.forget(mediaId);
    forgetPeaks(mediaId);
    void this.show();
  }

  seek(frame: number) {
    const end = totalFrames(this.project);
    this.frame = Math.max(0, Math.min(Math.round(frame), end));
    this.tell();
    if (this.playing) void this.play(this.playing);
    else void this.show();
  }

  async play(direction: Direction = 1) {
    const project = this.project;
    if (!project) return;
    const end = totalFrames(project);
    if (!end) { this.pause(); return; }
    this.sound?.stop();
    const run = ++this.run;
    if (direction === 1 && this.frame >= end) this.frame = 0;
    if (direction === -1 && this.frame <= 0) { this.pause(); return; }
    if (this.playing !== direction) this.loudest = 0;
    this.playing = direction;
    this.tell();
    const from = this.frame;
    await this.load(from);
    if (run !== this.run) return;

    let position: () => number;
    if (direction === 1) {
      const sound = this.mix();
      const zero = await sound.start(project, from);
      if (run !== this.run) return;
      sound.update(this.project!); // Mute or volume may have changed while the sound was loading.
      // Sound takes a moment to travel from the browser to the speakers. Pictures wait for it.
      position = () => from + (sound.context.currentTime - zero - (sound.context.outputLatency || 0)) * FPS;
    } else {
      const zero = performance.now(); // Backwards is silent.
      position = () => from - ((performance.now() - zero) / 1000) * FPS;
    }

    const step = () => {
      if (run !== this.run) return;
      const now = Math.floor(position() + 0.001);
      if (direction === 1 ? now >= end : now < 0) {
        this.pause();
        this.seek(direction === 1 ? end : 0);
        return;
      }
      const frame = Math.max(direction === 1 ? from : 0, now);
      this.loadAhead(frame, direction);
      if (frame !== this.frame) { this.frame = frame; this.tell(); if (Math.abs(frame - this.tidied) > 10) this.letGo(frame); }
      // If any layer is late, the last complete picture stays. Layers are never shown out of step with each other.
      this.draw(frame);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  pause() {
    this.run++;
    const was = this.playing;
    this.playing = 0;
    this.sound?.stop();
    if (was) { this.tell(); void this.show(); }
  }

  // ---- Pictures ----

  /** Clips visible at a frame, back to front: Video 1 is at the back, Video 3 in front. */
  private visible(frame: number): { clip: Clip; media: Media }[] {
    const project = this.project;
    if (!project) return [];
    // At the very end of the video, keep showing the last picture instead of black.
    const at = Math.min(frame, totalFrames(project) - 1);
    return project.tracks
      .filter((t) => t.kind === "video" && !t.hidden)
      .flatMap((t) => t.clips.filter((c) => c.start <= at && at < clipEnd(c)))
      .flatMap((clip) => { const media = findMedia(project, clip.mediaId); return media ? [{ clip, media }] : []; });
  }

  private video(clip: Clip): VideoFrames {
    let video = this.videos.get(clip.id);
    if (!video) this.videos.set(clip.id, (video = new VideoFrames(this.address(clip.mediaId), clip.speed)));
    return video;
  }

  private image(mediaId: string): Promise<ImageBitmap | null> {
    let image = this.images.get(mediaId);
    if (!image) {
      image = fetch(`${this.address(mediaId)}/image.webp`)
        .then((reply) => (reply.ok ? reply.blob() : Promise.reject(new Error("missing"))))
        .then((blob) => createImageBitmap(blob))
        .then((bitmap) => {
          if (this.images.get(mediaId) !== image) { bitmap.close(); return null; } // No longer wanted.
          this.readyImages.set(mediaId, bitmap);
          return bitmap;
        })
        .catch(() => { this.images.delete(mediaId); return null; });
      this.images.set(mediaId, image);
    }
    return image;
  }

  private load(frame: number): Promise<unknown> {
    const last = Math.min(frame, totalFrames(this.project) - 1);
    return Promise.all(this.visible(frame).map(({ clip, media }) =>
      media.kind === "image" ? this.image(media.id) : this.video(clip).load(sourceFrame(clip.in + last - clip.start, clip.speed)).catch(() => {})));
  }

  /** Lets go of clips that are not near the playhead. Otherwise a long project would fill the laptop's memory. */
  private letGo(frame: number) {
    this.tidied = frame;
    const near = new Set<string>(), pictures = new Set<string>();
    for (const track of this.project?.tracks ?? []) for (const clip of track.clips)
      if (track.kind === "video" && clip.start <= frame + 45 && clipEnd(clip) >= frame - 45) { near.add(clip.id); pictures.add(clip.mediaId); }
    for (const [id, video] of this.videos) if (!near.has(id)) { video.close(); this.videos.delete(id); }
    for (const id of this.images.keys()) if (!pictures.has(id)) { this.readyImages.get(id)?.close(); this.readyImages.delete(id); this.images.delete(id); }
  }

  private loadAhead(frame: number, direction: Direction) {
    for (const ahead of [5, 12, 20, 30]) {
      const at = frame + direction * ahead;
      if (at < 0 || at >= totalFrames(this.project)) continue;
      for (const { clip, media } of this.visible(at)) {
        if (media.kind === "image") void this.image(media.id);
        else if (ahead * clip.speed <= MOST_AHEAD) this.video(clip).now(sourceFrame(clip.in + at - clip.start, clip.speed));
      }
    }
    // Fast clips jump over many pictures, so the ones in between have to be asked for as well.
    for (const { clip, media } of this.visible(frame)) {
      if (clip.speed <= 1 || media.kind === "image") continue;
      const now = sourceFrame(clip.in + frame - clip.start, clip.speed), last = sourceFrame(clip.in + clip.length - 1, clip.speed);
      for (let more = 10; more <= Math.min(MOST_AHEAD, 30 * clip.speed); more += 10) {
        const wanted = now + more * direction;
        if (wanted >= 0 && wanted <= last) this.video(clip).now(wanted);
      }
    }
  }

  /** Draws the complete picture, or nothing if part of it is not ready. */
  private draw(frame: number): boolean {
    const context = this.canvas?.getContext("2d");
    if (!context || !this.project) return false;
    const at = Math.min(frame, totalFrames(this.project) - 1);
    const layers: Layer[] = [];
    for (const { clip, media } of this.visible(frame)) {
      const picture = media.kind === "image" ? this.readyImages.get(media.id) : this.video(clip).now(sourceFrame(clip.in + at - clip.start, clip.speed));
      if (!picture) return false;
      layers.push({ picture, width: media.width, height: media.height, fit: clip.fit });
    }
    drawPicture(context, this.project.canvas.width, this.project.canvas.height, layers);
    this.onDrawn?.(frame);
    return true;
  }

  /** Shows the current frame while paused. */
  async show() {
    const drawing = ++this.drawing;
    if (!this.playing) this.letGo(this.frame);
    for (let tries = 0; tries < 3; tries++) {
      await this.load(this.frame);
      if (drawing !== this.drawing || this.playing) return;
      if (this.draw(this.frame)) return;
    }
  }

  /** For tests: the mixed sound and its clock. */
  get mixer() { return this.sound; }
}

export const player = new Player();
export const usePlayhead = () => useSyncExternalStore(player.subscribe, () => player.frame);
export const usePlaying = () => useSyncExternalStore(player.subscribe, () => player.playing);
