import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Player } from "../../frontend/src/player/player";
import { expect, open, projectName, test } from "./editor";
import { exportProject, inspectExport, makeSyncProject } from "./material";

declare global { interface Window { myEditorPlayer: Player } }

/** Reads both barcodes and the flash from the preview, in the page. */
const readPreview = `(() => {
  const canvas = document.querySelector(".phone canvas");
  const context = canvas.getContext("2d");
  const white = (x, y) => context.getImageData(Math.round(x), Math.round(y), 1, 1).data[1] > 128;
  const number = (x, y, s) => { let n = 0; for (let b = 0; b < 12; b++) if (white(x + (b + 0.5) * s, y + s / 2)) n |= 1 << b; return n; };
  const k = 1080 / 1920;
  return { back: number(60, 40, 60), front: number(60 * k, 656 + 40 * k, 60 * k), flash: white(540, 1700) };
})`;

test.describe.configure({ timeout: 90_000 });

test("GO/NO-GO: two videos and two sounds stay together in the preview, and the export matches", async ({ editor, server }, info) => {
  const folder = await makeSyncProject(server);
  await open(editor, "Sync");
  await expect(projectName(editor)).toHaveText("Sync");

  // 1. Standing still: jump around, and every picture is exactly the right one on both tracks.
  const pictures: (string | number)[] = [];
  for (const frame of [0, 14, 15, 29, 30, 31, 100, 180, 254, 255, 200, 3, 269]) {
    await editor.evaluate((f) => new Promise<void>((done) => {
      const p = window.myEditorPlayer;
      p.onDrawn = (n) => { if (n === f) { p.onDrawn = null; done(); } };
      p.seek(f);
    }), frame);
    const seen = await editor.evaluate(`${readPreview}()`) as { back: number; front: number };
    expect(seen.back, `back track at ${frame}`).toBe(frame + 15);
    if (frame >= 15 && frame < 255) expect(seen.front, `front track at ${frame}`).toBe(frame + 15);
    if ([30, 100, 200].includes(frame)) {
      const png = await editor.evaluate(() => document.querySelector<HTMLCanvasElement>(".phone canvas")!.toDataURL());
      const file = path.join(info.outputDir, `preview-${frame}.png`);
      writeFileSync(await info.outputPath(`preview-${frame}.png`), Buffer.from(png.split(",")[1], "base64"));
      pictures.push(file, frame);
    }
  }

  // 2. Playing: log every picture drawn, and listen to the real mixed sound.
  const log = await editor.evaluate(`(async () => {
    const read = ${readPreview}, p = window.myEditorPlayer;
    p.seek(0);
    const drawn = [], beeps = [];
    let analyser, context, quiet = 0;
    p.onDrawn = (frame) => { if (!context) return; if (drawn.at(-1)?.frame !== frame) drawn.push({ frame, at: context.currentTime - (context.outputLatency || 0), ...read() }); };
    await p.play(1);
    context = p.mixer.context;
    analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    p.mixer.output.connect(analyser);
    const samples = new Float32Array(8192);
    await new Promise((done) => {
      const listen = setInterval(() => {
        const now = context.currentTime;
        analyser.getFloatTimeDomainData(samples);
        for (let n = 0; n < samples.length; n++) {
          const at = now - (samples.length - n) / 48000;
          if (at > quiet && Math.abs(samples[n]) > 0.2) { beeps.push(at); quiet = at + 0.5; }
        }
        if (!p.playing) { clearInterval(listen); done(); }
      }, 20);
    });
    p.onDrawn = null;
    return { drawn, beeps };
  })()`) as { drawn: { frame: number; at: number; back: number; front: number; flash: boolean }[]; beeps: number[] };

  const FLASHES = [30, 105, 180, 255];
  for (const d of log.drawn) {
    expect(d.flash, `flash at ${d.frame}`).toBe(FLASHES.some((f) => d.frame >= f && d.frame < f + 3));
    expect(d.back, `back track while playing ${d.frame}`).toBe(Math.min(d.frame, 269) + 15); // At the end, the last picture stays.
    if (d.frame >= 15 && d.frame < 255) expect(d.front, `front track while playing ${d.frame}`).toBe(d.frame + 15);
  }
  const flashes = log.drawn.filter((d, n) => d.flash && !log.drawn[n - 1]?.flash);
  expect(flashes).toHaveLength(4);
  // A busy computer may skip the first picture of a flash, so allow for which one was seen first.
  const gaps = flashes.map((f, n) => Math.round((f.at - log.beeps[n] - (f.frame - FLASHES[n]) / 30) * 1000));
  console.log(`Preview: ${log.drawn.length} of 270 pictures shown. Flash after beep, in milliseconds: ${gaps.join(", ")}`);
  expect(log.beeps).toHaveLength(4);
  for (const gap of gaps) { expect(gap).toBeGreaterThan(-20); expect(gap).toBeLessThan(50); }
  expect(log.drawn.length).toBeGreaterThan(200);

  // 3. The exported file.
  const { file } = await exportProject(server, folder);
  const report = inspectExport(file, ...pictures);
  console.log(`Export: ${JSON.stringify({ ...report, back: undefined, front: undefined })}`);
  expect(report).toMatchObject({
    codec: "h264", width: 1080, height: 1920, rate: "30/1", pixels: "yuv420p", frames: 270, audio: ["aac", "48000", 2], fastStart: true,
  });
  expect(report.seconds).toBeCloseTo(9, 1);
  expect(report.back).toEqual(Array.from({ length: 270 }, (_, n) => n + 15));
  expect(report.front.slice(15, 255)).toEqual(Array.from({ length: 240 }, (_, n) => n + 30));
  expect(report.flashStarts).toEqual([30, 105, 180, 255]);
  expect(report.beepStarts).toHaveLength(4);
  report.beepStarts.forEach((beep: number, n: number) => expect(Math.abs(beep - report.flashStarts[n])).toBeLessThan(0.25));
  for (const difference of report.difference) expect(difference).toBeLessThan(4);
});

for (const speed of [0.5, 2, 4]) test(`a video at ${speed}x plays the right pictures, together with its sound`, async ({ editor, server }) => {
  await makeSyncProject(server, speed);
  await open(editor, "Sync");
  await expect(projectName(editor)).toHaveText("Sync");
  const drawn = await editor.evaluate(`(async () => {
    const read = ${readPreview}, p = window.myEditorPlayer, drawn = [];
    p.onDrawn = (frame) => { if (drawn.at(-1)?.[0] !== frame) drawn.push([frame, read().back]); };
    await p.play(1);
    while (p.playing) await new Promise((r) => setTimeout(r, 20));
    p.onDrawn = null;
    return drawn;
  })()`) as [number, number][];
  console.log(`At ${speed}x: ${drawn.length} of 75 pictures shown`);
  for (const [frame, back] of drawn) expect(back, `picture ${frame}`).toBe(Math.floor((Math.min(frame, 74) * speed * 100) / 100));
  expect(drawn.length).toBeGreaterThan(35);
});
