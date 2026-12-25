import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { blockSaves, button, create, expect, open, projectName, saveStatus, test, type Server } from "./editor";
import { inspectExport, makeSyncProject, material } from "./material";

const timeline = (page: Page) => page.getByRole("group", { name: "Timeline tracks" });
const clips = (page: Page, track: string) => page.locator(`[data-track="${track}"] .clip`);
const saved = (page: Page) => expect(saveStatus(page)).toContainText("Saved");
const seek = (page: Page, frame: number) => page.evaluate((f) => window.myEditorPlayer.seek(f), frame);
/** [start, length, in] of each clip on a track, from the saved file. */
const layout = (server: Server, folder: string, track: string) =>
  server.read(folder).tracks.find((t: { id: string }) => t.id === track).clips.map((c: { start: number; length: number; in: number }) => [c.start, c.length, c.in]);

async function openSync(page: Page, server: Server) {
  const folder = await makeSyncProject(server);
  await open(page, "Sync");
  await expect(projectName(page)).toHaveText("Sync");
  await expect(clips(page, "video-1")).toHaveCount(1);
  return folder;
}
const pickFiles = (page: Page, ...files: string[]) => page.route("**/api/pick", (r) => r.fulfill({ json: files }));

test("import with the button, search, add, and keep the original untouched", async ({ editor, server }) => {
  const original = material("tall.mp4");
  const before = [statSync(original).mtimeMs, statSync(original).size];
  await create(editor, "Import");
  await pickFiles(editor, original, path.resolve("package.json"));
  await button(editor, "Import").click();
  await expect(button(editor, "Add tall.mp4")).toBeVisible({ timeout: 30_000 });
  await expect(editor.getByRole("alert")).toContainText(/not|cannot/i); // package.json is refused with a reason.
  await button(editor, "Close package.json").click();
  await expect(editor.getByRole("alert")).toHaveCount(0);

  const row = editor.getByRole("listitem").filter({ hasText: "tall.mp4" }).first();
  await expect(row).toContainText("0:10.0 · Not used");
  await expect(row.locator("img")).toHaveJSProperty("complete", true);
  await editor.getByPlaceholder("Search").fill("wide");
  await expect(editor.getByText('Nothing here is called "wide".')).toBeVisible();
  await editor.getByPlaceholder("Search").fill("TALL");
  await button(editor, "Add tall.mp4").click();
  await expect(row).toContainText("Used");
  await expect(clips(editor, "video-1")).toHaveCount(1);
  await expect(clips(editor, "audio-1")).toHaveCount(1); // Its own sound, on the first free Audio track.
  await saved(editor);
  const media = server.read("Import").media[0];
  expect(path.resolve(server.projects, "Import", media.path)).toBe(original); // Linked, not copied.
  expect([statSync(original).mtimeMs, statSync(original).size]).toEqual(before);

  for (let n = 0; n < 2; n++) await button(editor, "Undo").click(); // The clip, then the import itself.
  await expect(editor.getByText("Drag files here or click Import")).toBeVisible();
  for (let n = 0; n < 2; n++) await button(editor, "Redo").click();
  await expect(clips(editor, "video-1")).toHaveCount(1);
});

test("dropping a file copies it into the project", async ({ editor, server }) => {
  await create(editor, "Drop");
  const data = readFileSync(material("tall.mp4")).toString("base64");
  await editor.evaluate((base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "my: clip?.mp4"));
    window.dispatchEvent(new DragEvent("dragover", { dataTransfer: transfer, cancelable: true }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, cancelable: true }));
  }, data);
  await expect(button(editor, "Add my: clip?.mp4")).toBeVisible({ timeout: 30_000 });
  await saved(editor);
  const media = server.read("Drop").media[0];
  expect(media.path).toMatch(/^media\//);
  expect(existsSync(path.join(server.projects, "Drop", media.path))).toBe(true);
});

test("drag a file from the Library onto a track, and refuse a wrong track", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  const from = editor.locator(".media-row", { hasText: "tall.mp4" });
  await button(editor, "Fit").click();
  await from.dragTo(editor.locator('[data-track="video-3"] .lane'), { targetPosition: { x: 4, y: 15 } });
  await expect(clips(editor, "video-3")).toHaveCount(1);
  await expect(clips(editor, "audio-3")).toHaveCount(1);
  await saved(editor);
  expect(layout(server, folder, "video-3")).toEqual([[0, 300, 0]]); // Snapped to the beginning.
  await from.dragTo(editor.locator('[data-track="voice-1"] .lane'), { targetPosition: { x: 4, y: 15 } });
  await expect(clips(editor, "voice-1")).toHaveCount(0);
});

test("move, trim and snap with the mouse, and Esc cancels", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  const drag = async (x: number, y: number, dx: number, dy = 0, cancel = false) => {
    await editor.mouse.move(x, y);
    await editor.mouse.down();
    await editor.mouse.move(x + dx / 2, y + dy / 2);
    await editor.mouse.move(x + dx, y + dy);
    if (cancel) await editor.keyboard.press("Escape");
    await editor.mouse.up();
  };
  const box = async () => (await clips(editor, "video-2").boundingBox())!; // 4 screen points for each frame.
  await seek(editor, 0);
  let b = await box();
  await drag(b.x + 100, b.y + 15, 200, 0, true);
  await saved(editor);
  expect(layout(server, folder, "video-2")).toEqual([[15, 240, 30]]);

  await drag(b.x + 100, b.y + 15, 200);
  await saved(editor);
  await expect.poll(() => layout(server, folder, "video-2")).toEqual([[65, 240, 30]]);
  expect(layout(server, folder, "audio-2")).toEqual([[65, 240, 30]]); // The linked sound moved along.

  b = await box();
  await drag(b.x + 100, b.y + 15, -255); // 63.75 frames: one frame short of the beginning, so it snaps there.
  await expect.poll(() => layout(server, folder, "video-2")).toEqual([[0, 240, 30]]);
  b = await box();
  await drag(b.x + 3, b.y + 15, 80); // Its left edge.
  await expect.poll(() => layout(server, folder, "video-2")).toEqual([[20, 220, 50]]);
  expect(layout(server, folder, "audio-2")).toEqual([[20, 220, 50]]);
  b = await box();
  await drag(b.x + 100, b.y + 15, 0, 37); // Down one track, to Video 3.
  await expect(clips(editor, "video-3")).toHaveCount(1);
  await expect.poll(() => layout(server, folder, "video-3")).toEqual([[20, 220, 50]]);
  for (let n = 0; n < 4; n++) await button(editor, "Undo").click();
  await expect.poll(() => layout(server, folder, "video-2")).toEqual([[15, 240, 30]]);
});

test("every editing shortcut works on the timeline", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  const key = (k: string) => editor.keyboard.press(k);
  const frame = () => editor.evaluate(() => window.myEditorPlayer.frame);
  await expect(timeline(editor)).toBeFocused();
  await key("ArrowRight"); expect(await frame()).toBe(1);
  await key("Shift+ArrowRight"); expect(await frame()).toBe(31);
  await key("ArrowLeft"); expect(await frame()).toBe(30);
  await key("Shift+ArrowLeft"); expect(await frame()).toBe(0);
  await key("ArrowDown"); expect(await frame()).toBe(15);
  await key("ArrowDown"); expect(await frame()).toBe(255);
  await key("ArrowUp"); expect(await frame()).toBe(15);
  await key("End"); expect(await frame()).toBe(270);
  await key("Home"); expect(await frame()).toBe(0);

  await seek(editor, 100);
  await key(".");
  await key("s"); // Splits the first clip and its linked sound.
  await expect(clips(editor, "video-1")).toHaveCount(2);
  await expect(clips(editor, "audio-1")).toHaveCount(2);
  await expect(clips(editor, "video-2")).toHaveCount(1);
  await saved(editor);
  expect(layout(server, folder, "video-1")).toEqual([[0, 100, 15], [100, 170, 115]]);
  await key("Control+c");
  await seek(editor, 400); // Past the end, so the playhead stays at the end: 270.
  await key("Control+v");
  await key("Control+d");
  await expect.poll(() => layout(server, folder, "video-1")).toEqual([[0, 100, 15], [100, 170, 115], [270, 170, 115], [440, 170, 115]]);
  await key("Delete");
  await expect(clips(editor, "video-1")).toHaveCount(3);
  await clips(editor, "video-1").nth(1).click({ position: { x: 150, y: 15 } });
  await key("Shift+Delete"); // The later clips close the gap.
  await expect.poll(() => layout(server, folder, "video-1")).toEqual([[0, 100, 15], [100, 170, 115]]);
  await clips(editor, "video-1").nth(1).click({ position: { x: 150, y: 15 } });
  await key("Control+x");
  await expect(clips(editor, "video-1")).toHaveCount(1);
  await key("Control+z");
  await expect(clips(editor, "video-1")).toHaveCount(2);
  await key("Control+Shift+z");
  await expect(clips(editor, "video-1")).toHaveCount(1);

  await key("m");
  await expect(editor.getByRole("heading", { name: "Marker" })).toBeVisible();
  await editor.getByLabel("Note").fill("Beat drops");
  await expect(editor.locator(".marker")).toHaveAttribute("aria-label", /Beat drops/);
  await timeline(editor).focus();
  await key("n");
  await expect(button(editor, "Snapping")).toHaveAttribute("aria-pressed", "false");
  const width = async () => (await clips(editor, "video-1").first().boundingBox())!.width;
  const normal = await width();
  await key("="); expect(await width()).toBeGreaterThan(normal);
  await key("-"); await key("-"); expect(await width()).toBeLessThan(normal);
  await key("\\");
  await key("Space");
  await expect(button(editor, "Pause")).toBeVisible();
  await key("k");
  await expect(button(editor, "Play")).toBeVisible();
  await seek(editor, 60);
  await key("j");
  await expect.poll(frame).toBeLessThan(50);
  await key("l");
  await expect.poll(frame).toBeGreaterThan(55);
  await key("Space");
  await key("Control+s");
  await expect(editor.getByRole("status")).toHaveText("Everything is saved.");
});

test("Ctrl+S, Ctrl+D, Ctrl+E and letters are left to the browser outside the timeline and preview", async ({ editor, server }) => {
  await openSync(editor, server);
  // Remembers whether the editor took each key for itself.
  await editor.evaluate(() => { (window as never as { taken: boolean[] }).taken = []; window.addEventListener("keydown", (e) => { (window as never as { taken: boolean[] }).taken.push(e.defaultPrevented); e.preventDefault(); }); });
  const taken = () => editor.evaluate(() => (window as never as { taken: boolean[] }).taken.splice(0));
  await editor.getByPlaceholder("Search").focus();
  for (const key of ["Control+s", "Control+d", "Control+e", "Control+z", "s", "Delete"]) await editor.keyboard.press(key);
  expect((await taken()).filter(Boolean)).toEqual([]);
  await expect(clips(editor, "video-1")).toHaveCount(1);
  await timeline(editor).focus();
  await editor.keyboard.press("Control+s");
  await editor.keyboard.press("Control+d");
  await editor.locator(".preview").focus();
  await editor.keyboard.press("Control+e");
  expect((await taken()).filter(Boolean)).toHaveLength(3);
  await expect(editor.getByRole("region", { name: "Export" })).toBeVisible();
});

test("clip settings: volume, mute, unlink and fit", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  const clipOf = (track: string) => server.read(folder).tracks.find((t: { id: string }) => t.id === track).clips[0];
  await clips(editor, "video-2").click({ position: { x: 200, y: 15 } });
  const slider = editor.getByRole("slider", { name: /^Volume/ });
  await slider.focus();
  for (let n = 0; n < 4; n++) await editor.keyboard.press("ArrowLeft");
  await expect(editor.getByText("Volume: 80%")).toBeVisible();
  await button(editor, "Mute its sound").click();
  await editor.getByRole("radio", { name: "Fill" }).check();
  await saved(editor);
  await expect.poll(() => clipOf("audio-2")).toMatchObject({ volume: 0.8, muted: true });
  await expect.poll(() => clipOf("video-2").fit).toBe("fill");
  await button(editor, "Unlink sound").click();
  await clips(editor, "video-2").click({ position: { x: 200, y: 15 } });
  await timeline(editor).focus();
  await editor.keyboard.press("Alt+ArrowRight");
  await expect.poll(() => [clipOf("video-2").start, clipOf("audio-2").start]).toEqual([16, 15]);
  for (let n = 0; n < 5; n++) await button(editor, "Undo").click(); // The four slider steps are one undo.
  await expect.poll(() => clipOf("audio-2")).toMatchObject({ volume: 1, muted: false, start: 15 });
  expect(clipOf("video-2").fit).toBe("fit");
});

test("track controls: mute, solo, hide, lock and volume", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  const track = (id: string) => server.read(folder).tracks.find((t: { id: string }) => t.id === id);
  await button(editor, "Hide Video 2").click();
  await button(editor, "Lock Video 1").click();
  await clips(editor, "video-1").click({ position: { x: 20, y: 15 } });
  await button(editor, "Delete").click();
  await expect(editor.getByRole("status")).toHaveText("Video 1 is locked. Unlock it first.");
  await expect(clips(editor, "video-1")).toHaveCount(1);
  await button(editor, "Mute Audio 1").click();
  await editor.locator("button.track-name", { hasText: "Audio 2" }).click();
  await button(editor, "Solo").click();
  await editor.getByRole("slider", { name: /^Track volume/ }).fill("50");
  await expect.poll(() => track("audio-2")).toMatchObject({ solo: true, volume: 0.5 });
  expect(track("audio-1").muted && track("video-2").hidden && track("video-1").locked).toBe(true);
  for (let n = 0; n < 5; n++) await button(editor, "Undo").click();
  await expect.poll(() => [track("audio-2").solo, track("audio-2").volume, track("audio-1").muted, track("video-2").hidden, track("video-1").locked])
    .toEqual([false, 1, false, false, false]);
});

test("export shows progress, never writes over an earlier video, and can be cancelled", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  const card = editor.getByRole("region", { name: "Export" });
  await button(editor, "Export").click();
  await expect(card.getByRole("progressbar")).toBeVisible();
  await button(editor, "Cancel export").click();
  await expect(card).toContainText("Export cancelled");
  await button(editor, "Export").click();
  await expect(card).toContainText("Exporting");
  await clips(editor, "video-2").click({ position: { x: 200, y: 15 } }); // The editor stays usable meanwhile.
  await button(editor, "Delete").click();
  await expect(clips(editor, "video-2")).toHaveCount(0);
  await expect(card).toContainText("Export finished", { timeout: 45_000 });
  await expect(card).toContainText(/Sync\.mp4.*(KB|MB)/);
  const file = path.join(server.projects, folder, "exports", "Sync.mp4");
  expect(inspectExport(file)).toMatchObject({ frames: 270, width: 1080, height: 1920 });
  const first = statSync(file).mtimeMs;
  await button(editor, "Export").click();
  await expect(card).toContainText("Sync (2).mp4", { timeout: 45_000 });
  expect(statSync(file).mtimeMs).toBe(first);
});

test("restore the last session after a crash, with unsaved edits", async ({ editor, server, context }) => {
  await openSync(editor, server);
  await blockSaves(editor);
  await clips(editor, "video-2").click({ position: { x: 200, y: 15 } });
  await button(editor, "Delete").click();
  await expect(clips(editor, "video-2")).toHaveCount(0);
  await server.crash();
  await server.start();
  const page = await context.newPage(); // A new window, as after a browser crash.
  await editor.close();
  await page.goto(server.url);
  await button(page, "Restore your last session").click();
  await expect(projectName(page)).toHaveText("Sync");
  await expect(clips(page, "video-1")).toHaveCount(1);
  await expect(clips(page, "video-2")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Brought back your last changes");
});

test("a moved original is reported, and Find file repairs it", async ({ editor, server, allowErrors }) => {
  allowErrors.value = true; // The browser logs the preview copies that are missing on purpose.
  const folder = await openSync(editor, server);
  const file = path.join(server.projects, folder, "project.json");
  const { writeFileSync, rmSync } = await import("node:fs");
  await saved(editor);
  await editor.goto("about:blank");
  const project = server.read(folder);
  project.media[1].path = "../gone/wide.mp4";
  writeFileSync(file, JSON.stringify(project));
  rmSync(path.join(server.projects, folder, "cache", project.media[0].id), { recursive: true }); // Preview copies come back by themselves.
  await editor.goto(server.url); // Reopens the project by itself.
  await expect(editor.getByText("Original not found")).toHaveCount(1);
  await pickFiles(editor, material("wide.mp4"));
  await button(editor, "Find file wide.mp4").click();
  await expect(editor.getByText("Original not found")).toHaveCount(0, { timeout: 30_000 });
  await expect(clips(editor, "video-2")).toHaveCount(1);
  await expect.poll(() => existsSync(path.join(server.projects, folder, "cache", project.media[0].id, "video.ivf")), { timeout: 30_000 }).toBe(true);
});

test("settings are remembered, and every size from 90% to 150% works", async ({ editor, server }) => {
  await openSync(editor, server);
  await editor.setViewportSize({ width: 1366, height: 768 });
  await button(editor, "Settings").click();
  await button(editor, "Smaller").click();
  await expect(editor.getByText("Size of the editor: 90%")).toBeVisible();
  await expect(button(editor, "Smaller")).toHaveAttribute("aria-disabled", "true");
  for (let n = 100; n <= 150; n += 10) { await button(editor, "Larger").click(); await expect(editor.getByText(`Size of the editor: ${n}%`)).toBeVisible(); }
  await editor.getByRole("checkbox", { name: /Reduce motion/ }).check();
  await button(editor, "Done").click();
  await editor.reload();
  await expect(clips(editor, "video-1")).toHaveCount(1);
  await expect(editor.locator("html")).toHaveClass("still");
  // The mouse still lands on the right frame.
  const box = (await editor.locator(".ruler").boundingBox())!;
  await editor.mouse.click(box.x + 100 * 4 * 1.5, box.y + 20);
  expect(await editor.evaluate(() => window.myEditorPlayer.frame)).toBe(100);
  expect(await editor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("the right-click menu works by keyboard, and no accessibility problems while editing", async ({ editor, server }) => {
  await openSync(editor, server);
  const axe = async () => expect((await new AxeBuilder({ page: editor }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" | ")}`)).toEqual([]);
  await axe();
  await editor.keyboard.press("m");
  await axe();
  await clips(editor, "video-1").click({ button: "right", position: { x: 30, y: 15 } });
  await expect(editor.getByRole("menuitem", { name: /Split/ })).toBeFocused();
  await axe();
  await editor.keyboard.press("ArrowDown");
  await expect(editor.getByRole("menuitem", { name: /Copy/ })).toBeFocused();
  await editor.keyboard.press("Enter");
  await expect(editor.getByRole("status")).toContainText("Copied");
  await axe();
  await editor.locator("button.track-name", { hasText: "Audio 2" }).click();
  await axe();
  await button(editor, "Settings").click();
  await axe();
  await button(editor, "Shortcuts").last().click();
  await expect(editor.getByText("Delete and close gap")).toBeVisible();
  await axe();
});
