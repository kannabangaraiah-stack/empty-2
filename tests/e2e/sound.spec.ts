import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { button, create, expect, open, projectName, python, root, saveStatus, test, type Server } from "./editor";
import { exportProject, finished } from "./material";

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] } });
test.describe.configure({ timeout: 60_000 });

const settings = (page: Page) => page.getByRole("complementary", { name: /settings/i });
const slider = (page: Page, name: string | RegExp) => settings(page).getByRole("slider", { name });
const saved = (page: Page) => expect(saveStatus(page)).toContainText("Saved", { timeout: 15_000 });

/** A project with real sounds: "voice" speaks from second 1 to 2, "music" is one long tone. */
async function withSounds(page: Page, server: Server, clips: Record<string, object[]> = {}) {
  const post = async (url: string, body: unknown, method = "POST") => (await fetch(server.url + url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const { folder, project } = await post("/api/projects", { name: "Sounds" });
  execFileSync(python, ["-c", `
import sys, wave, numpy
def save(name, sound):
    with wave.open(name, "wb") as f:
        f.setnchannels(1); f.setsampwidth(2); f.setframerate(48000); f.writeframes((sound * 32767).astype("<i2").tobytes())
t = numpy.arange(48000 * 6) / 48000
save(sys.argv[1] + "/voice.wav", 0.1 * numpy.sin(2 * numpy.pi * 300 * t) * ((t >= 1) & (t < 2) | (t >= 4) & (t < 5)))
save(sys.argv[1] + "/music.wav", 0.5 * numpy.sin(2 * numpy.pi * 500 * t))
`, server.projects], { cwd: root });
  const jobs = await post(`/api/projects/${folder}/import`, { paths: ["voice.wav", "music.wav"].map((f) => path.join(server.projects, f)) });
  const [voice, music] = [await finished(server, folder, jobs[0].id), await finished(server, folder, jobs[1].id)];
  for (const job of jobs) await fetch(`${server.url}/api/jobs/${job.id}`, { method: "DELETE" });
  project.media = [voice, music];
  for (const [track, list] of Object.entries(clips))
    project.tracks.find((t: { id: string }) => t.id === track).clips = list.map((c, n) => ({ id: `${track}-c${n}`, start: 0, in: 0, length: 180, ...c, mediaId: (c as { voice?: boolean }).voice ? voice.id : music.id }));
  await post(`/api/projects/${folder}`, { project, baseRevision: 1, window: "test" }, "PUT");
  await open(page, "Sounds");
  await expect(projectName(page)).toHaveText("Sounds");
  return folder as string;
}
const clipOf = (server: Server, folder: string, track: string, n = 0) => server.read(folder).tracks.find((t: { id: string }) => t.id === track).clips[n];

/** Loudness of the real speaker output at some frames while it plays. */
const listen = (page: Page, frames: number[], from = 0) => page.evaluate(async ([frames, from]) => {
  const p = window.myEditorPlayer;
  p.seek(from);
  await p.play(1);
  const heard: number[] = [];
  for (const frame of frames) {
    while (p.playing && p.frame < frame) await new Promise((r) => setTimeout(r, 4));
    heard.push(Math.max(...p.mixer!.levels()));
  }
  p.pause();
  return heard;
}, [frames, from] as const);

test("speed, fades and points from the panel: saved, heard, undone exactly, and kept after reopening", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{}] });
  await editor.locator(".clip").click();
  await saved(editor);
  const start = JSON.stringify(server.read(folder).tracks);

  await slider(editor, /^Speed/).fill("200");
  await expect(editor.locator(".clip-name")).toContainText("2x");
  await saved(editor);
  await expect.poll(() => clipOf(server, folder, "audio-1")).toMatchObject({ speed: 2, length: 90 });
  await slider(editor, /^Fade in/).fill("30");
  await slider(editor, /^Fade out/).fill("45");
  await editor.evaluate(() => window.myEditorPlayer.seek(35));
  await button(editor, "Add point").click();
  await editor.evaluate(() => window.myEditorPlayer.seek(40));
  await button(editor, "Add point").click();
  await slider(editor, "Volume at 0:01:10").fill("20");
  await saved(editor);
  await expect.poll(() => clipOf(server, folder, "audio-1")).toMatchObject({ fadeIn: 30, fadeOut: 45, points: [{ at: 35, volume: 1 }, { at: 40, volume: 0.2 }] });

  const [quiet, loud, low] = await listen(editor, [5, 34, 44]);
  expect(quiet).toBeLessThan(0.25);
  expect(loud).toBeGreaterThan(0.42);
  expect(low).toBeLessThan(0.2);

  const edited = JSON.stringify(server.read(folder).tracks);
  while ((await button(editor, "Undo").getAttribute("aria-disabled")) !== "true") await button(editor, "Undo").click();
  await saved(editor);
  await expect.poll(() => JSON.stringify(server.read(folder).tracks)).toBe(start);
  while ((await button(editor, "Redo").getAttribute("aria-disabled")) !== "true") await button(editor, "Redo").click();
  await saved(editor);
  await expect.poll(() => JSON.stringify(server.read(folder).tracks)).toBe(edited);
  await editor.reload();
  await expect(editor.locator(".clip-name")).toContainText("2x");
});

test("fade corners and volume points can be dragged, and Esc cancels", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{}] });
  await editor.locator(".clip").click();
  const drag = async (target: string, x: number, y: number, drop = true) => {
    const box = (await editor.locator(target).boundingBox())!;
    await editor.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await editor.mouse.down();
    await editor.mouse.move(box.x + box.width / 2 + x, box.y + box.height / 2 + y, { steps: 4 });
    if (!drop) await editor.keyboard.press("Escape");
    await editor.mouse.up();
  };
  await drag('[data-fade="in"]', 120, 0);
  await expect.poll(() => clipOf(server, folder, "audio-1").fadeIn).toBe(30); // 4 screen points for each frame.
  await drag('[data-fade="out"]', -80, 0, false);
  await drag('[data-fade="out"]', -80, 0);
  await expect.poll(() => clipOf(server, folder, "audio-1").fadeOut).toBe(20);

  const box = (await editor.locator(".clip").boundingBox())!;
  await editor.mouse.dblclick(box.x + 400, box.y + 22);
  await expect(editor.locator("[data-point]")).toHaveCount(1);
  await drag("[data-point]", 40, 10);
  await expect.poll(() => clipOf(server, folder, "audio-1").points[0]?.at).toBe(110);
  expect(clipOf(server, folder, "audio-1").points[0].volume).toBeLessThan(0.6);
  await editor.locator("[data-point]").click({ button: "right" });
  await editor.getByRole("menuitem", { name: "Delete point" }).click();
  await expect(editor.locator("[data-point]")).toHaveCount(0);
  expect(clipOf(server, folder, "audio-1")).toMatchObject({ start: 0, length: 180 });
});

test("a crossfade blends two clips, and ends when they are pulled apart", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{ length: 60 }, { start: 60, in: 90, length: 60 }] });
  await editor.locator(".clip").nth(1).click();
  await slider(editor, /^Crossfade with the clip before/).fill("20");
  await expect(editor.locator(".crossfade")).toHaveCount(1);
  await expect.poll(() => clipOf(server, folder, "audio-1", 1)).toMatchObject({ crossfade: 20, start: 60 });
  const heard = await listen(editor, [45, 58, 62, 80]);
  expect(Math.min(...heard)).toBeGreaterThan(0.3); // No silence.
  await editor.locator(".clip").nth(1).focus();
  await editor.keyboard.press("Alt+ArrowRight");
  await expect(editor.locator(".crossfade")).toHaveCount(0);
});

test("two whole files with nothing to spare can still be blended: the second one moves", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{}, { start: 180 }] });
  await editor.locator(".clip").nth(1).click();
  await slider(editor, /^Crossfade with the clip before/).fill("30");
  await expect(editor.locator(".status .message")).toContainText("starts 1.0 s earlier");
  await expect.poll(() => clipOf(server, folder, "audio-1", 1)).toMatchObject({ crossfade: 30, start: 180, in: 30, length: 150 });
});

test("even voice level measures, can be undone, and never touches the original", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "voice-1": [{ voice: true }] });
  await editor.locator(".clip").click();
  const [before] = await listen(editor, [50], 35);
  await button(editor, "Even voice level").click();
  await expect(button(editor, "Even voice level")).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
  await saved(editor);
  expect(clipOf(server, folder, "voice-1").even).toMatchObject({ target: -16, peak: -1.5 });
  const [after] = await listen(editor, [50], 35);
  expect(after).toBeGreaterThan(before * 1.4);
  await button(editor, "Undo").click();
  await expect(button(editor, "Even voice level")).toHaveAttribute("aria-pressed", "false");
});

test("music goes down under the voice, on the screen and in the speakers", async ({ editor, server }) => {
  await withSounds(editor, server, { "voice-1": [{ voice: true, volume: 0.05 }], "audio-1": [{}] });
  await button(editor, "Audio 1").click();
  await button(editor, "Lower under voice").click();
  await expect(editor.locator(".ducked")).toHaveCount(2);
  await slider(editor, /^How much lower/).fill("80");
  const [normal, lowered, back] = await listen(editor, [20, 45, 85]);
  expect(normal).toBeGreaterThan(0.45);
  expect(lowered).toBeLessThan(0.16);
  expect(back).toBeGreaterThan(0.45);
});

test("the meter warns, Turn down fixes it, and the export says so too", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{}], "audio-2": [{}], "audio-3": [{}] });
  await listen(editor, [20]);
  await expect(editor.locator(".meter")).toContainText("Too loud");
  const { tooLoudAt } = await exportProject(server, folder) as unknown as { tooLoudAt: number };
  expect(tooLoudAt).toBe(0);
  await button(editor, "Turn down").first().click();
  await listen(editor, [20]);
  await expect(editor.locator(".meter")).not.toContainText("Too loud");
  await saved(editor);
  expect(await exportProject(server, folder)).toMatchObject({ tooLoudAt: null });
});

test("recording: nothing is kept until it is used, then it is one step to undo", async ({ editor, server }) => {
  await create(editor, "Talk");
  const talk = () => readdirSync(path.join(server.projects, "Talk"), { recursive: true }).filter((f) => String(f).endsWith(".wav"));
  await button(editor, "Record voice").click();
  await expect(button(editor, "Start recording").first()).toBeVisible();
  await expect(editor.locator(".recorder select")).not.toHaveValue("");
  const record = async () => {
    await button(editor, "Start recording").first().click();
    await expect(editor.locator(".on-air")).toContainText("0:02", { timeout: 8000 });
    await editor.locator(".recorder").getByRole("button", { name: "Stop recording" }).click();
    await expect(editor.getByLabel("Your recording")).toBeVisible();
  };
  await record();
  expect(talk()).toEqual([]);
  await button(editor, "Record again").click();
  await expect(button(editor, "Start recording").first()).toBeVisible();
  await record();
  for (const [n, name] of [[1, "Voice-over 1.wav"], [2, "Voice-over 2.wav"]] as const) {
    if (n === 2) { await button(editor, "Record voice").click(); await record(); }
    await button(editor, "Use this recording").click();
    await expect(editor.locator(".clip")).toHaveCount(n, { timeout: 15_000 });
    await expect(editor.locator(".recorder")).toHaveCount(0);
    expect(talk().some((f) => String(f).endsWith(name))).toBe(true);
  }
  await saved(editor);
  const used = clipOf(server, "Talk", "voice-1");
  expect(used.length).toBeGreaterThan(55);
  await button(editor, "Undo").click();
  await expect(editor.locator(".clip")).toHaveCount(1);
  await expect(editor.locator(".media-row")).toHaveCount(1);
  expect(talk()).toHaveLength(2); // Undo never deletes a recording from the disk.
});

test("a voice recorded while the video plays lands in the right place", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{}] });
  await editor.evaluate(() => window.myEditorPlayer.seek(30));
  await button(editor, "Record voice").click();
  await editor.getByLabel(/Play the video while I record/).check();
  await button(editor, "Start recording").first().click();
  await expect.poll(() => editor.evaluate(() => window.myEditorPlayer.frame)).toBeGreaterThan(90);
  await editor.locator(".recorder").getByRole("button", { name: "Stop recording" }).click();
  const stopped = await editor.evaluate(() => window.myEditorPlayer.frame);
  await button(editor, "Use this recording").click();
  await expect(editor.locator(".voice .clip")).toHaveCount(1, { timeout: 15_000 });
  await saved(editor);
  const clip = clipOf(server, folder, "voice-1");
  expect(clip.start).toBe(30);
  expect(Math.abs(clip.start + clip.length - stopped)).toBeLessThan(8);
});

test("a refused microphone is explained in plain words", async ({ editor }) => {
  await create(editor, "No mic");
  await editor.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError")); });
  await button(editor, "Record voice").click();
  await expect(editor.locator(".recorder")).toContainText("not allowed to use the microphone");
  await button(editor, "Close recorder").click();
  await expect(editor.locator(".recorder")).toHaveCount(0);
});

// ---- Problems that the Round 2 reviewers found ----

test("a recording that was not used yet keeps the project open", async ({ editor, server }) => {
  await create(editor, "Other");
  await create(editor, "Talk");
  await button(editor, "Record voice").click();
  await button(editor, "Start recording").first().click();
  await expect(editor.locator(".on-air")).toContainText("0:01");
  await editor.keyboard.press("Space"); // Must not start the video in the middle of a recording.
  expect(await editor.evaluate(() => window.myEditorPlayer.playing)).toBe(0);
  await open(editor, "Other");
  await expect(editor.getByRole("dialog")).toContainText("recording that is not used yet");
  await editor.keyboard.press("Escape");
  await expect(projectName(editor)).toHaveText("Talk");
  await editor.locator(".recorder").getByRole("button", { name: "Stop recording" }).click();
  await open(editor, "Other");
  await expect(editor.getByRole("dialog")).toContainText("recording that is not used yet");
  await editor.keyboard.press("Escape");
  await button(editor, "Use this recording").click();
  await expect(editor.locator(".clip")).toHaveCount(1, { timeout: 15_000 });
  await open(editor, "Other");
  await expect(projectName(editor)).toHaveText("Other");
  expect(server.read("Talk").media).toHaveLength(1);
});

test("the recorder can be used with the keyboard alone, and focus stays in it", async ({ editor }) => {
  await create(editor, "Keys");
  await button(editor, "Record voice").focus();
  await editor.keyboard.press("Enter");
  await editor.locator(".recorder").getByRole("button", { name: "Start recording" }).focus();
  await editor.keyboard.press("Enter");
  await expect(editor.locator(".recorder").getByRole("button", { name: "Stop recording" })).toBeFocused();
  await expect(editor.locator(".on-air")).toContainText("0:01");
  await editor.keyboard.press("Enter");
  await expect(button(editor, "Use this recording")).toBeFocused();
});

test("sliders keep the keyboard and the panel keeps its place", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{}] });
  await editor.locator(".clip").click();
  const speed = slider(editor, /^Speed/);
  await speed.focus();
  for (let n = 0; n < 4; n++) { await editor.keyboard.press("ArrowRight"); if (n === 1) await editor.waitForTimeout(500); }
  await expect(speed).toBeFocused();
  await expect.poll(() => clipOf(server, folder, "audio-1").speed).toBe(1.2);
  await expect(speed).toHaveValue("120");
  const panel = editor.locator(".settings");
  await slider(editor, /^Fade out/).scrollIntoViewIfNeeded();
  const place = await panel.evaluate((el) => el.scrollTop);
  expect(place).toBeGreaterThan(20);
  await slider(editor, /^Fade out/).fill("30");
  await expect.poll(() => clipOf(server, folder, "audio-1").fadeOut).toBe(30);
  expect(await panel.evaluate((el) => el.scrollTop)).toBe(place);
  await button(editor, "Normal speed").focus();
  await editor.keyboard.press("Enter");
  await expect(speed).toBeFocused();
});

test("Delete removes a chosen volume point, not the clip", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{ points: [{ at: 50, volume: 1 }, { at: 90, volume: 0.5 }] }] });
  await editor.locator(".clip").click({ position: { x: 20, y: 25 } });
  await editor.locator("[data-point='50']").click();
  await editor.keyboard.press("Delete");
  await expect(editor.locator("[data-point]")).toHaveCount(1);
  await expect(editor.locator(".clip")).toHaveCount(1);
  await editor.keyboard.press("Delete");
  await expect(editor.locator(".clip")).toHaveCount(0);
  await editor.keyboard.press("Control+z");
  await expect.poll(() => clipOf(server, folder, "audio-1")?.points).toEqual([{ at: 90, volume: 0.5 }]);
});

test("a clip split while it is measured is evened as a whole, and Redo survives", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "voice-1": [{ voice: true }] });
  await editor.locator(".clip").click();
  await editor.keyboard.press("m");
  await editor.keyboard.press("Control+z");
  let letGo = () => {};
  const held = new Promise<void>((done) => { letGo = done; });
  await editor.route("**/jobs", async (route) => { await held; await route.continue(); });
  await editor.locator(".clip").click();
  await button(editor, "Even voice level").click();
  await expect(editor.locator(".status .message")).toContainText("Listening");
  await editor.keyboard.press("Control+Shift+z");
  await editor.keyboard.press("Control+z");
  await editor.evaluate(() => window.myEditorPlayer.seek(45));
  await editor.keyboard.press("s");
  await expect(editor.locator(".clip")).toHaveCount(2);
  letGo();
  await expect.poll(() => server.read(folder).tracks.flatMap((t: { clips: { even: unknown }[] }) => t.clips).filter((c: { even: unknown }) => c.even).length, { timeout: 15_000 }).toBe(2);
});

test("unsaved changes from a Round 1 editor open without the new fields", async ({ editor, server }) => {
  const folder = await withSounds(editor, server, { "audio-1": [{}] });
  await editor.route("**/api/projects/**", (r) => (r.request().method() === "PUT" ? new Promise(() => {}) : r.continue()));
  await editor.locator(".clip").click();
  await editor.keyboard.press("m");
  await expect(editor.locator(".marker")).toHaveCount(1);
  await editor.waitForTimeout(400);
  // Make the draft look as Round 1 wrote it.
  const changed = await editor.evaluate(() => {
    const name = Object.keys(localStorage).find((k) => k.startsWith("my-editor-draft:"))!;
    const draft = JSON.parse(localStorage.getItem(name)!);
    draft.project.formatVersion = 2;
    for (const t of draft.project.tracks) { delete t.duck; for (const c of t.clips) for (const k of ["speed", "fadeIn", "fadeOut", "crossfade", "points", "even"]) delete c[k]; }
    // Written last, after the page has written its own on leaving.
    window.addEventListener("pagehide", () => localStorage.setItem(name, JSON.stringify(draft)));
    return draft.project.markers.length;
  });
  expect(changed).toBe(1);
  editor.on("dialog", (d) => void d.accept());
  await editor.unroute("**/api/projects/**");
  await editor.reload();
  await expect(editor.locator(".marker")).toHaveCount(1);
  await expect(editor.locator(".clip")).toHaveCount(1);
  await saved(editor);
  expect(server.read(folder).formatVersion).toBe(3);
});
