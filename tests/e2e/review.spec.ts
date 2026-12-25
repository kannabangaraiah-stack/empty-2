// Problems that the Round 1 reviewers found. Each has a test here so that it cannot come back unnoticed.
import type { Page } from "@playwright/test";
import { button, create, expect, open, projectName, saveStatus, test, type Server } from "./editor";
import { makeSyncProject, material } from "./material";

const timeline = (page: Page) => page.getByRole("group", { name: "Timeline tracks" });
const clips = (page: Page, track: string) => page.locator(`[data-track="${track}"] .clip`);
const saved = (page: Page) => expect(saveStatus(page)).toContainText("Saved");
const seek = (page: Page, frame: number) => page.evaluate((f) => window.myEditorPlayer.seek(f), frame);
const message = (page: Page) => page.locator(".status");
const pickFiles = (page: Page, ...files: string[]) => page.route("**/api/pick", (r) => r.fulfill({ json: files }));
const track = (server: Server, folder: string, id: string) => server.read(folder).tracks.find((t: { id: string }) => t.id === id).clips;

async function openSync(page: Page, server: Server) {
  const folder = await makeSyncProject(server);
  await open(page, "Sync");
  await expect(projectName(page)).toHaveText("Sync");
  await expect(clips(page, "video-1")).toHaveCount(1);
  return folder;
}

test("deleting everything while playing stops playback", async ({ editor, server }) => {
  await openSync(editor, server);
  await timeline(editor).focus();
  await editor.keyboard.press("Space");
  await expect.poll(() => editor.evaluate(() => window.myEditorPlayer.frame)).toBeGreaterThan(10);
  await editor.keyboard.press("Control+a");
  await editor.keyboard.press("Delete");
  await expect(clips(editor, "video-1")).toHaveCount(0);
  await expect.poll(() => editor.evaluate(() => [window.myEditorPlayer.playing, window.myEditorPlayer.frame])).toEqual([0, 0]);
});

test("the preview lets go of clips it has passed, so memory stays small", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  await timeline(editor).focus();
  for (let frame = 20; frame < 260; frame += 20) { await editor.keyboard.press("Escape"); await seek(editor, frame); await editor.keyboard.press("s"); }
  await saved(editor);
  expect(track(server, folder, "video-1").length).toBeGreaterThan(8);
  const held = () => editor.evaluate(() => (window.myEditorPlayer as unknown as { videos: Map<string, unknown> }).videos.size);
  for (let frame = 0; frame < 260; frame += 10) {
    await seek(editor, frame);
    await editor.waitForTimeout(30);
    expect(await held()).toBeLessThanOrEqual(12); // Two tracks, and only the pieces within 45 frames.
  }
  expect(await held()).toBeGreaterThan(0);
});

test("split leaves clips alone that are not selected", async ({ editor, server }) => {
  await openSync(editor, server);
  await clips(editor, "video-2").click({ position: { x: 100, y: 15 } });
  await seek(editor, 5); // Only Video 1 is here.
  await timeline(editor).focus();
  await editor.keyboard.press("s");
  await expect(message(editor)).toContainText("not over the selected clip");
  await expect(clips(editor, "video-1")).toHaveCount(1);
});

test("a gap can be clicked and closed", async ({ editor, server }) => {
  const folder = await openSync(editor, server);
  await expect.poll(() => track(server, folder, "video-2")[0].start).toBe(15);
  await editor.locator('[data-track="video-2"] .lane').click({ position: { x: 20, y: 15 } });
  await expect(message(editor)).toContainText("an empty space");
  await editor.locator('[data-track="video-2"] .lane').click({ button: "right", position: { x: 20, y: 15 } });
  await editor.getByRole("menuitem", { name: /Close this gap/ }).click();
  await expect.poll(() => track(server, folder, "video-2")[0].start).toBe(0);
  expect(track(server, folder, "audio-2")[0].start).toBe(0); // Its linked sound came along.
});

test("Space plays after a button or slider was clicked, and Esc in a menu keeps the selection", async ({ editor, server }) => {
  await openSync(editor, server);
  await clips(editor, "video-2").click({ position: { x: 100, y: 15 } });
  await editor.getByRole("slider", { name: /^Volume/ }).click();
  await editor.keyboard.press("Space");
  await expect.poll(() => editor.evaluate(() => window.myEditorPlayer.playing)).toBe(1);
  await editor.keyboard.press("Space");
  const selected = await editor.locator(".clip.selected").count();
  expect(selected).toBeGreaterThan(0);
  await clips(editor, "video-2").focus();
  await editor.keyboard.press("Shift+F10");
  await expect(editor.getByRole("menu")).toBeVisible();
  await editor.keyboard.press("Escape");
  await expect(editor.getByRole("menu")).toHaveCount(0);
  await expect(editor.locator(".clip.selected")).toHaveCount(selected);
});

test("a finished import keeps Redo, and reopening the same project keeps the small pictures", async ({ editor }) => {
  await create(editor, "Redo");
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  await editor.route("**/jobs", async (r) => { await held; await r.continue(); });
  await pickFiles(editor, material("tall.mp4"));
  await button(editor, "Import").click();
  await timeline(editor).focus();
  await editor.keyboard.press("m");
  await expect(editor.locator(".marker")).toHaveCount(1);
  await timeline(editor).focus();
  await editor.keyboard.press("Control+z");
  await expect(editor.locator(".marker")).toHaveCount(0);
  release();
  await expect(button(editor, "Add tall.mp4")).toBeVisible({ timeout: 20_000 });
  await button(editor, "Redo").click();
  await expect(editor.locator(".marker")).toHaveCount(1);
  await expect(button(editor, "Add tall.mp4")).toBeVisible();
  await saved(editor);
  await open(editor, "Redo");
  await expect(editor.locator(".media-row img")).toHaveCount(1);
});

test("a lost connection does not abandon an export, and a double click starts only one", async ({ editor, server, allowErrors }) => {
  allowErrors.value = true; // The lost connection is on purpose.
  const folder = await openSync(editor, server);
  let failures = 0, started = 0;
  await editor.route("**/jobs", (r) => (failures++ === 1 ? r.abort() : r.continue()));
  editor.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/export")) started++; });
  await button(editor, "Export").dblclick();
  const card = editor.getByRole("region", { name: "Export" });
  await expect(card).toContainText("Export finished", { timeout: 25_000 });
  expect(failures).toBeGreaterThan(2);
  expect(started).toBe(1);
  expect(folder).toBeTruthy();
});

test("a file on a different drive has a clear note", async ({ editor, server }) => {
  const folder = await makeSyncProject(server);
  const { project } = await (await fetch(`${server.url}/api/projects/${folder}`)).json();
  Object.assign(project.media[0], { path: material("tall.mp4"), pathKind: "absolute" });
  const reply = await fetch(`${server.url}/api/projects/${folder}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project, baseRevision: project.revision, window: "test" }),
  });
  expect(reply.ok).toBe(true);
  await open(editor, "Sync");
  await expect(editor.getByText("On another drive")).toHaveCount(1);
});
