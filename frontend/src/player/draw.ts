import type { Fit } from "../project";

/** Where a picture goes: left, top, width, height. backend/export.py has the same sums. */
export function place(width: number, height: number, W: number, H: number, mode: Fit): [number, number, number, number] {
  const scale = (mode === "fill" ? Math.max : Math.min)(W / width, H / height);
  const even = (n: number) => Math.max(2, 2 * Math.floor((n * scale) / 2 + 0.5));
  const w = even(width), h = even(height);
  return [2 * Math.floor((W - w) / 4), 2 * Math.floor((H - h) / 4), w, h];
}

export interface Layer { picture: CanvasImageSource; width: number; height: number; fit: Fit }

const surface = (width: number, height: number) => {
  const context = new OffscreenCanvas(width, height).getContext("2d")!;
  context.imageSmoothingQuality = "high";
  return context;
};
const EDGE = 12; // Extra border, so that the blur has something to mix in at the edges.
let small: OffscreenCanvasRenderingContext2D | null = null;
let blurred: OffscreenCanvasRenderingContext2D | null = null;

/** Draws one complete picture of the project, back layer first. W and H are the project's size, whatever the canvas size. */
export function drawPicture(context: CanvasRenderingContext2D, W: number, H: number, layers: Layer[]) {
  const { canvas } = context;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = "#000";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(canvas.width / W, canvas.height / H);
  context.imageSmoothingQuality = "high";
  for (const { picture, width, height, fit } of layers) {
    const [x, y, w, h] = place(width, height, W, H, fit);
    if (fit === "blur" && (w !== W || h !== H)) drawBlurred(context, W, H, picture, width, height);
    context.drawImage(picture, x, y, w, h);
  }
}

/** The export does the same: shrink to a tenth, blur a little, stretch back up. */
function drawBlurred(context: CanvasRenderingContext2D, W: number, H: number, picture: CanvasImageSource, width: number, height: number) {
  const bw = Math.floor(W / 10), bh = Math.floor(H / 10);
  if (small?.canvas.width !== bw || small.canvas.height !== bh) {
    small = surface(bw, bh);
    blurred = surface(bw + 2 * EDGE, bh + 2 * EDGE);
  }
  small.clearRect(0, 0, bw, bh);
  small.drawImage(picture, ...place(width, height, bw, bh, "fill"));
  const soft = blurred!;
  soft.clearRect(0, 0, bw + 2 * EDGE, bh + 2 * EDGE);
  soft.filter = "blur(3px)";
  // Repeat the outermost pixels into the border, as FFmpeg's blur does.
  soft.drawImage(padded(small, bw, bh), 0, 0);
  soft.filter = "none";
  context.drawImage(soft.canvas, EDGE, EDGE, bw, bh, 0, 0, W, H);
}

let border: OffscreenCanvasRenderingContext2D | null = null;
function padded(from: OffscreenCanvasRenderingContext2D, w: number, h: number) {
  if (border?.canvas.width !== w + 2 * EDGE || border.canvas.height !== h + 2 * EDGE) border = surface(w + 2 * EDGE, h + 2 * EDGE);
  border.imageSmoothingEnabled = false;
  border.clearRect(0, 0, w + 2 * EDGE, h + 2 * EDGE);
  // [from start, from size, to start, to size] for: before, middle, after.
  const spans = (n: number) => [[0, 1, 0, EDGE], [0, n, EDGE, n], [n - 1, 1, EDGE + n, EDGE]];
  for (const [sx, sw, dx, dw] of spans(w)) for (const [sy, sh, dy, dh] of spans(h)) border.drawImage(from.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
  return border.canvas;
}
