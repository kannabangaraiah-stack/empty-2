import { audible, percent, type Shape } from "../mix";
import { FPS, isSound, type Clip, type Project } from "../project";
import { getState, say, set } from "../store";
import { loadPeaks, shapesNow } from "./peaks";

const SAMPLE_RATE = 48_000;
export const SAMPLES_PER_FRAME = SAMPLE_RATE / FPS;
const BYTES_PER_SAMPLE = 4; // Two channels of 16 bits.
const PIECE = 30; // Sound is fetched one second (30 frames) at a time.
const AHEAD = 3 * FPS;
const KEEP_PIECES = 60;
const WAIT = "Preparing the sound. It will play in a moment.";
const LISTEN = 4096; // Samples the level meter looks at: longer than the time between two screen updates.

/** A clip on its way to the speakers. `shape` follows fades, points and ducking. `volume` is the steady part. */
interface Voice { clip: Clip; shape: GainNode; volume: GainNode; line: Shape }

/** Plays all sound tracks through one mixer, each piece placed at an exact sample. */
export class Sound {
  readonly context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
  /** Everything passes through here, so the level meter and tests can listen to the finished mix. */
  readonly output = this.context.createGain();
  private meters = [0, 1].map(() => new AnalyserNode(this.context, { fftSize: LISTEN }));
  private samples = new Float32Array(LISTEN);
  private pieces = new Map<string, Promise<AudioBuffer | null>>();
  private voices = new Map<string, Voice>();
  private playing = new Set<AudioBufferSourceNode>();
  private run = 0;
  private preparing = 0;
  private timer: number | undefined;
  private from = 0;
  private zero = 0;

  constructor(private readonly address: (mediaId: string) => string, private readonly changed: (mediaId: string) => string) {
    this.output.connect(this.context.destination);
    const sides = this.context.createChannelSplitter(2);
    this.output.connect(sides);
    this.meters.forEach((meter, side) => sides.connect(meter, side));
  }

  /** The context time at which frame `from` is heard, once the first second of sound is ready. */
  async start(project: Project, from: number): Promise<number> {
    this.stop();
    const run = this.run;
    await this.context.resume();
    // Ducking needs to know where the voices are.
    if (project.tracks.some((t) => t.duck)) await Promise.all(project.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips.map((c) => loadPeaks(c.mediaId))));
    const lines = shapesNow(project);
    const heardUntil = (clip: Clip) => lines.get(clip.id)!.first + lines.get(clip.id)!.curve.length - 1;
    const clips = project.tracks.filter(isSound).flatMap((t) => t.clips).filter((c) => heardUntil(c) > from);
    const begins = (clip: Clip) => Math.max(from, lines.get(clip.id)!.first);
    const slow = window.setTimeout(() => { if (run === this.run) say(WAIT); }, 700);
    await Promise.all(clips.filter((c) => begins(c) < from + PIECE).map((c) => this.piece(c, Math.floor((c.in + begins(c) - c.start) / PIECE))));
    clearTimeout(slow);
    if (getState().message?.text === WAIT) set({ message: null });
    if (run !== this.run) return 0;

    this.from = from;
    this.zero = this.context.currentTime + 0.06;
    for (const clip of clips) {
      const shape = this.context.createGain(), volume = this.context.createGain();
      shape.connect(volume).connect(this.output);
      this.voices.set(clip.id, { clip, shape, volume, line: lines.get(clip.id)! });
    }
    const gains = audible(project);
    for (const voice of this.voices.values()) {
      voice.volume.gain.value = gains.get(voice.clip.id) ?? 0;
      this.follow(voice, from, true);
    }
    const next = new Map(clips.map((c) => [c.id, begins(c)]));
    const schedule = () => {
      const heard = from + (this.context.currentTime - this.zero) * FPS;
      for (const clip of clips) {
        const end = heardUntil(clip);
        let at = next.get(clip.id)!;
        while (at < end && at < heard + AHEAD) {
          const inFile = clip.in + at - clip.start;
          const index = Math.floor(inFile / PIECE);
          const length = Math.min((index + 1) * PIECE - inFile, end - at);
          void this.place(run, clip, index, inFile - index * PIECE, length, this.when(at));
          at += length;
        }
        next.set(clip.id, at);
      }
    };
    schedule();
    this.timer = window.setInterval(schedule, 250);
    return this.zero;
  }

  /** Seconds until the first frame leaves the speakers. */
  untilHeard = () => this.zero + (this.context.outputLatency || 0) - this.context.currentTime;

  private when = (frame: number) => this.zero + (frame - this.from) / FPS;

  /** Makes a clip's loudness follow its line from a frame on. The browser's audio engine does the rest exactly. */
  private follow({ shape, line }: Voice, frame: number, fresh = false) {
    const from = Math.max(line.first, frame), curve = line.curve.subarray(from - line.first);
    if (!fresh) shape.gain.cancelScheduledValues(0);
    if (curve.length < 2) return;
    if (from > frame || fresh) shape.gain.value = curve[0];
    shape.gain.setValueCurveAtTime(curve, this.when(from), (curve.length - 1) / FPS);
  }

  private async place(run: number, clip: Clip, index: number, offset: number, length: number, when: number) {
    const buffer = await this.piece(clip, index);
    if (run !== this.run || !buffer) return;
    const late = Math.max(0, this.context.currentTime - when); // Only after a hiccup: join in at the right place.
    if (late >= length / FPS) return;
    const node = this.context.createBufferSource();
    node.buffer = buffer;
    node.connect(this.voices.get(clip.id)!.shape);
    node.start(when + late, offset / FPS + late, length / FPS - late);
    this.playing.add(node);
    node.onended = () => this.playing.delete(node);
  }

  /** Where a clip's sound comes from: the plain copy, or a faster, slower or evened-out version of it. */
  private source = ({ mediaId, speed, even }: Clip) =>
    percent(speed) === 100 && !even ? `${this.address(mediaId)}/audio.pcm`
      : `${this.changed(mediaId)}?speed=${percent(speed) / 100}${even ? `&even=${encodeURIComponent(JSON.stringify(even))}` : ""}`;

  /** Starts making a clip's version early, so that Play does not have to wait for it. */
  async prepare(project: Project) {
    // One after the other: the browser allows few requests at once, and saving must not have to wait for these.
    const turn = ++this.preparing;
    for (const clip of project.tracks.filter(isSound).flatMap((t) => t.clips)) {
      if (turn !== this.preparing) return;
      if (percent(clip.speed) !== 100 || clip.even) await this.piece(clip, Math.floor(clip.in / PIECE));
    }
  }

  private piece(clip: Clip, index: number): Promise<AudioBuffer | null> {
    const source = this.source(clip), key = `${source}#${index}`;
    let piece = this.pieces.get(key);
    if (piece) this.pieces.delete(key); // Put back below as the most recently used.
    piece ??= this.fetchPiece(source, index).catch(() => (this.pieces.delete(key), null));
    this.pieces.set(key, piece);
    if (this.pieces.size > KEEP_PIECES) this.pieces.delete(this.pieces.keys().next().value!);
    return piece;
  }

  private async fetchPiece(source: string, index: number): Promise<AudioBuffer | null> {
    const size = PIECE * SAMPLES_PER_FRAME * BYTES_PER_SAMPLE;
    const reply = await fetch(source, { cache: "no-store", headers: { Range: `bytes=${index * size}-${(index + 1) * size - 1}` } });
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

  /** A preview copy was remade, so what was loaded from it is out of date. */
  forget(mediaId: string) {
    for (const key of this.pieces.keys()) if (key.includes(`/${mediaId}`)) this.pieces.delete(key);
  }

  /** Changes to volume, mute, solo, fades, points and ducking are heard at once, without restarting. */
  update(project: Project) {
    const gains = audible(project), lines = shapesNow(project);
    // The next frame border that is safely in the future.
    const soon = Math.ceil(this.from + (this.context.currentTime + 0.02 - this.zero) * FPS);
    for (const voice of this.voices.values()) {
      voice.volume.gain.value = gains.get(voice.clip.id) ?? 0;
      const line = lines.get(voice.clip.id);
      if (!line || line === voice.line) continue;
      voice.line = line;
      this.follow(voice, Math.max(this.from, soon));
    }
  }

  /** The loudest sample just now, left and right. 1 is the most that a sound file can hold. */
  levels(): number[] {
    return this.meters.map((meter) => {
      meter.getFloatTimeDomainData(this.samples);
      let top = 0;
      for (const sample of this.samples) top = Math.max(top, Math.abs(sample));
      return top;
    });
  }

  stop() {
    this.run++;
    clearInterval(this.timer);
    this.playing.forEach((node) => { node.onended = null; node.stop(); node.disconnect(); });
    this.playing.clear();
    this.voices.forEach(({ shape, volume }) => { shape.disconnect(); volume.disconnect(); });
    this.voices.clear();
  }
}
