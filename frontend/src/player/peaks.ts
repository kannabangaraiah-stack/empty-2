import { api } from "../api";
import { shapes, talking, type Shape } from "../mix";
import type { Project } from "../project";
import { getState, set } from "../store";

/** The loudest moment of each frame of a sound (0 to 255). Used for waveforms and to notice when someone speaks. */
const known = new Map<string, Uint8Array | null | Promise<Uint8Array | null>>();
let loaded = 0;

export function loadPeaks(mediaId: string): Uint8Array | null | Promise<Uint8Array | null> {
  const { folder, files } = getState();
  if (!folder || !files[mediaId]?.ready) return null; // Asked again once the preview copies are ready.
  const address = api.preview(folder, mediaId, "peaks.bin");
  let found = known.get(address);
  if (found === undefined) {
    found = fetch(address).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : null)).catch(() => null)
      .then((peaks) => { if (peaks) known.set(address, peaks); else known.delete(address); loaded++; set({}); return peaks; });
    known.set(address, found);
  }
  return found;
}

/** The peaks if they are here already. Otherwise they start loading, and the screen is drawn again when they arrive. */
export const peaksNow = (mediaId: string): Uint8Array | null => {
  const found = loadPeaks(mediaId);
  return found instanceof Promise ? null : found;
};

export function forgetPeaks(mediaId: string) {
  for (const address of known.keys()) if (address.includes(`/${mediaId}/`)) known.delete(address);
  loaded++;
}

let last: { project: Project; loaded: number; files: unknown; shapes: Map<string, Shape>; voices: [number, number][] } | null = null;
/** The loudness of every sound clip over time. Kept until the project changes, because many parts of the screen ask. */
export function shapesNow(project: Project): Map<string, Shape> {
  const { files } = getState();
  if (last?.project !== project || last.loaded !== loaded || last.files !== files) {
    const found = shapes(project, peaksNow);
    // A clip whose loudness stayed the same keeps its old line, so its waveform is not drawn again.
    for (const [id, now] of found) {
      const old = last?.shapes.get(id);
      if (old && old.first === now.first && old.curve.length === now.curve.length && now.curve.every((v, n) => v === old.curve[n])) found.set(id, old);
    }
    last = { project, loaded, files, shapes: found, voices: project.tracks.some((t) => t.duck) ? talking(project, peaksNow) : [] };
  }
  return last!.shapes;
}

/** Where someone speaks. Empty if no track gets quieter under voices, because then nobody needs to know. */
export const voicesNow = (project: Project) => (shapesNow(project), last!.voices);
