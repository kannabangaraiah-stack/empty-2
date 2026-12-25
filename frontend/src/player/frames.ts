/**
 * Exact pictures from a video's preview copy.
 *
 * A normal <video> element shows "about" the right picture. Here each picture is fetched and decoded by its
 * number, so picture 100 is always picture 100, the same one the export uses.
 */

interface Contents { width: number; height: number; keyframeEvery: number; sizes: number[] }
type Group = { frames: Promise<ImageBitmap[]>; ready: ImageBitmap[] | null; used: number };

const FILE_HEADER = 32;
const FRAME_HEADER = 12;
const KEEP_GROUPS = 4; // At normal speed. Fast clips need more.
// Groups of 10 pictures: the one playing and the next three. Each picture takes about 2 MB of memory.

export class VideoFrames {
  private contents: Promise<Contents & { offsets: number[] }>;
  private known: (Contents & { offsets: number[] }) | null = null;
  private groups = new Map<number, Group>();
  private clock = 0;
  private closed = false;
  private readonly keep: number;

  constructor(private readonly address: string, speed: number) {
    this.keep = Math.ceil(KEEP_GROUPS * Math.min(2, Math.max(1, speed)));
    this.contents = fetch(`${address}/video.json`).then(async (reply) => {
      if (!reply.ok) throw new Error("The preview copy is missing.");
      const contents = (await reply.json()) as Contents;
      const offsets = [FILE_HEADER];
      for (const size of contents.sizes) offsets.push(offsets.at(-1)! + FRAME_HEADER + size);
      return (this.known = { ...contents, offsets });
    });
    this.contents.catch(() => {});
  }

  /** The picture if it is already decoded. Otherwise null, and it starts being fetched. */
  now(frame: number): ImageBitmap | null {
    if (!this.known) return null;
    const { keyframeEvery, sizes } = this.known;
    const n = Math.min(frame, sizes.length - 1);
    return this.group(Math.floor(n / keyframeEvery))?.ready?.[n % keyframeEvery] ?? null;
  }

  /** Gets pictures ready before they are needed. */
  async load(frame: number): Promise<void> {
    const { keyframeEvery, sizes } = await this.contents;
    await this.group(Math.floor(Math.max(0, Math.min(frame, sizes.length - 1)) / keyframeEvery))?.frames;
  }

  private group(index: number): Group | null {
    if (this.closed) return null;
    let group = this.groups.get(index);
    if (!group) {
      const made: Group = { frames: this.decode(index), ready: null, used: ++this.clock };
      made.frames.then(
        (frames) => { if (this.groups.get(index) === made) made.ready = frames; else frames.forEach((f) => f.close()); },
        () => { if (this.groups.get(index) === made) this.groups.delete(index); },
      );
      this.groups.set(index, (group = made));
      this.forgetOldest();
    }
    group.used = ++this.clock;
    return group;
  }

  private forgetOldest() {
    while (this.groups.size > this.keep) {
      const [index, group] = [...this.groups].reduce((a, b) => (a[1].used < b[1].used ? a : b));
      this.groups.delete(index);
      group.ready?.forEach((f) => f.close());
    }
  }

  private async decode(index: number): Promise<ImageBitmap[]> {
    const { width, height, keyframeEvery, sizes, offsets } = await this.contents;
    const first = index * keyframeEvery;
    const last = Math.min(first + keyframeEvery, sizes.length);
    const reply = await fetch(`${this.address}/video.ivf`, { headers: { Range: `bytes=${offsets[first]}-${offsets[last] - 1}` } });
    if (reply.status !== 206) throw new Error("The preview copy could not be read.");
    const bytes = await reply.arrayBuffer();

    const pictures: Promise<ImageBitmap>[] = [];
    let problem: DOMException | null = null;
    const decoder = new VideoDecoder({
      output: (frame) => pictures.push(createImageBitmap(frame).finally(() => frame.close())),
      error: (e) => { problem = e; },
    });
    decoder.configure({
      codec: "vp8", codedWidth: width, codedHeight: height, hardwareAcceleration: "prefer-software",
      colorSpace: { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false },
    });
    for (let n = first; n < last; n++) {
      const data = new Uint8Array(bytes, offsets[n] - offsets[first] + FRAME_HEADER, sizes[n]);
      decoder.decode(new EncodedVideoChunk({ type: n === first ? "key" : "delta", timestamp: n, data }));
    }
    await decoder.flush();
    decoder.close();
    if (problem || pictures.length !== last - first) throw problem ?? new Error("Some pictures could not be decoded.");
    return Promise.all(pictures);
  }

  close() {
    this.closed = true;
    this.groups.forEach((group) => group.ready?.forEach((f) => f.close()));
    this.groups.clear();
  }
}
