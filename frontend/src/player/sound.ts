import { clipEnd, FPS, isSound, type Clip, type Project, type Track } from "../project";

const SAMPLE_RATE = 48_000;
export const SAMPLES_PER_FRAME = SAMPLE_RATE / FPS;
const BYTES_PER_SAMPLE = 4; // Two channels of 16 bits.
const PIECE = 30; // Sound is fetched one second (30 frames) at a time.
const AHEAD = 3 * FPS;
const KEEP_PIECES = 60;

/** How loud each clip is after its own volume, its track's volume, mute and solo. The export uses the same rule. */
export function loudness(project: Project): Map<string, number> {
  const tracks = project.tracks.filter(isSound);
  const solo = tracks.some((t) => t.solo);
  const gain = (t: Track, c: Clip) => (t.muted || c.muted || (solo && !t.solo) ? 0 : t.volume * c.volume);
  return new Map(tracks.flatMap((t) => t.clips.map((c) => [c.id, gain(t, c)] as const)));
}

/** Plays all sound tracks through one mixer, each piece placed at an exact sample. */
export class Sound {
  readonly context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
  /** Everything passes through here, so tests can listen to the finished mix. */
  readonly output = this.context.createGain();
  private pieces = new Map<string, Promise<AudioBuffer | null>>();
  private gains = new Map<string, GainNode>();
  private playing = new Set<AudioBufferSourceNode>();
  private run = 0;
  private timer: number | undefined;

  constructor(private readonly address: (mediaId: string) => string) {
    this.output.connect(this.context.destination);
  }

  /** The context time at which frame `from` is heard, once the first second of sound is ready. */
  async start(project: Project, from: number): Promise<number> {
    this.stop();
    const run = this.run;
    await this.context.resume();
    const clips = project.tracks.filter(isSound).flatMap((t) => t.clips).filter((c) => clipEnd(c) > from);
    await Promise.all(clips.filter((c) => c.start < from + PIECE).map((c) => this.piece(c.mediaId, this.first(c, from))));
    if (run !== this.run) return 0;

    this.update(project);
    const zero = this.context.currentTime + 0.06;
    const next = new Map(clips.map((c) => [c.id, Math.max(from, c.start)]));
    const schedule = () => {
      const heard = from + (this.context.currentTime - zero) * FPS;
      for (const clip of clips) {
        let at = next.get(clip.id)!;
        while (at < clipEnd(clip) && at < heard + AHEAD) {
          const inFile = clip.in + at - clip.start;
          const index = Math.floor(inFile / PIECE);
          const length = Math.min((index + 1) * PIECE - inFile, clipEnd(clip) - at);
          void this.place(run, clip, index, inFile - index * PIECE, length, zero + (at - from) / FPS);
          at += length;
        }
        next.set(clip.id, at);
      }
    };
    schedule();
    this.timer = window.setInterval(schedule, 250);
    return zero;
  }

  private first = (clip: Clip, from: number) => Math.floor((clip.in + Math.max(0, from - clip.start)) / PIECE);

  private async place(run: number, clip: Clip, index: number, offset: number, length: number, when: number) {
    const buffer = await this.piece(clip.mediaId, index);
    if (run !== this.run || !buffer) return;
    const late = Math.max(0, this.context.currentTime - when); // Only after a hiccup: join in at the right place.
    if (late >= length / FPS) return;
    const node = this.context.createBufferSource();
    node.buffer = buffer;
    node.connect(this.gains.get(clip.id)!);
    node.start(when + late, offset / FPS + late, length / FPS - late);
    this.playing.add(node);
    node.onended = () => this.playing.delete(node);
  }

  private piece(mediaId: string, index: number): Promise<AudioBuffer | null> {
    const key = `${mediaId}/${index}`;
    let piece = this.pieces.get(key);
    if (piece) this.pieces.delete(key); // Put back below as the most recently used.
    piece ??= this.fetchPiece(mediaId, index).catch(() => (this.pieces.delete(key), null));
    this.pieces.set(key, piece);
    if (this.pieces.size > KEEP_PIECES) this.pieces.delete(this.pieces.keys().next().value!);
    return piece;
  }

  private async fetchPiece(mediaId: string, index: number): Promise<AudioBuffer | null> {
    const size = PIECE * SAMPLES_PER_FRAME * BYTES_PER_SAMPLE;
    const reply = await fetch(`${this.address(mediaId)}/audio.pcm`, { headers: { Range: `bytes=${index * size}-${(index + 1) * size - 1}` } });
    if (reply.status === 416) return null; // Past the end of the sound: silence.
    if (reply.status !== 206) throw new Error("The sound could not be read.");
    const samples = new Int16Array(await reply.arrayBuffer());
    const count = samples.length >> 1;
    if (!count) return null;
    const buffer = this.context.createBuffer(2, PIECE * SAMPLES_PER_FRAME, SAMPLE_RATE);
    const [left, right] = [buffer.getChannelData(0), buffer.getChannelData(1)];
    for (let n = 0; n < count; n++) { left[n] = samples[2 * n] / 32768; right[n] = samples[2 * n + 1] / 32768; }
    return buffer;
  }

  /** Volume, mute and solo changes are heard at once, without restarting. */
  update(project: Project) {
    for (const [id, gain] of loudness(project)) {
      let node = this.gains.get(id);
      if (!node) {
        node = this.context.createGain();
        node.connect(this.output);
        this.gains.set(id, node);
      }
      node.gain.value = gain;
    }
  }

  stop() {
    this.run++;
    clearInterval(this.timer);
    this.playing.forEach((node) => { node.onended = null; node.stop(); node.disconnect(); });
    this.playing.clear();
    this.gains.forEach((node) => node.disconnect());
    this.gains.clear();
  }

  close() { this.stop(); void this.context.close(); }
}
