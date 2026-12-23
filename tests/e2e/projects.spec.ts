import { cpSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { blockSaves, button, create, expect, open, projectName, rename, saveStatus, test } from "./editor";

test("make, rename, save, close and reopen a project with the mouse", async ({ editor, server, context }) => {
  await button(editor, "New").first().click();
  await editor.getByLabel("Project name").fill("Friday reel");
  await button(editor, "Create project").click();
  await expect(saveStatus(editor)).toContainText("Saved");
  await button(editor, "Rename").click();
  await editor.getByLabel("New name").fill("Saturday reel");
  await editor.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  await button(editor, "Save").click();
  await expect(editor.getByRole("status")).toHaveText("Everything is saved.");
  expect(server.read("Friday reel").name).toBe("Saturday reel");

  await editor.close();
  await server.crash();
  await server.start();
  const again = await context.newPage();
  await again.goto(server.url);
  await expect(projectName(again)).toHaveText("No project open");
  await button(again, "Open").first().click();
  await again.getByRole("dialog").getByRole("button", { name: "Saturday reel" }).click();
  await expect(projectName(again)).toHaveText("Saturday reel");
  await expect(saveStatus(again)).toContainText("Saved");
});

test("undo and redo, by keyboard and button", async ({ editor, server }) => {
  await create(editor, "A");
  await expect(button(editor, "Undo")).toHaveAttribute("aria-disabled", "true");
  await rename(editor, "B");
  await rename(editor, "C");
  await editor.keyboard.press("Control+z");
  await expect(projectName(editor)).toHaveText("B");
  await button(editor, "Undo").click();
  await expect(projectName(editor)).toHaveText("A");
  await editor.keyboard.press("Control+Shift+z");
  await expect(projectName(editor)).toHaveText("B");
  await editor.keyboard.press("Control+y");
  await expect(projectName(editor)).toHaveText("C");
  await button(editor, "Undo").click();
  await rename(editor, "D");
  await expect(button(editor, "Redo")).toHaveAttribute("aria-disabled", "true");
  await expect(saveStatus(editor)).toContainText("Saved");
  expect(server.read("A").name).toBe("D");
});

test("changes save by themselves", async ({ editor, server }) => {
  await create(editor, "Auto");
  await rename(editor, "Auto 2");
  await expect(saveStatus(editor)).toContainText("Saved");
  expect(server.read("Auto").name).toBe("Auto 2");
});

test("refreshing keeps the project open", async ({ editor }) => {
  await create(editor, "Stay");
  await editor.reload();
  await expect(projectName(editor)).toHaveText("Stay");
});

test("browser crash before saving: the change comes back", async ({ editor, server, context }) => {
  await create(editor, "Crash");
  await blockSaves(editor);
  await rename(editor, "Not yet saved");
  expect(server.read("Crash").name).toBe("Crash");
  await editor.close({ runBeforeUnload: false });
  const again = await context.newPage();
  await again.goto(server.url);
  await open(again, "Crash");
  await expect(projectName(again)).toHaveText("Not yet saved");
  await expect(again.getByRole("status")).toContainText("Brought back your last changes");
  await expect(saveStatus(again)).toContainText("Saved");
  expect(server.read("Crash").name).toBe("Not yet saved");
});

test("helper program crash: keeps working, then saves when it is back", async ({ editor, server, allowErrors }) => {
  allowErrors.value = true; // The browser itself logs the failed connections.
  await create(editor, "Server");
  await server.crash();
  await rename(editor, "While offline");
  await expect(saveStatus(editor)).toHaveText(/Not saved, trying again/);
  await expect(editor.getByRole("status")).toContainText("run start.bat again");
  await server.start();
  await expect(saveStatus(editor)).toContainText("Saved", { timeout: 10_000 });
  await expect(editor.getByRole("status")).toBeEmpty();
  expect(server.read("Server").name).toBe("While offline");
});

test("damaged project file: the safety copy opens and the file is repaired", async ({ editor, server }) => {
  await create(editor, "Damage");
  await rename(editor, "Damage 2");
  await button(editor, "Save").click();
  await create(editor, "Other");
  writeFileSync(path.join(server.projects, "Damage", "project.json"), '{"cut off');
  await open(editor, "Damage");
  await expect(editor.getByRole("status")).toContainText("safety copy");
  await expect(saveStatus(editor)).toContainText("Saved");
  expect(server.read("Damage").name).toBe("Damage");
});

for (const [choice, result] of [["Keep this window's version", "From two"], ["Use the other version", "From one"]]) {
  test(`two windows: ${choice}`, async ({ editor, server, context }) => {
    await create(editor, "Shared");
    const two = await context.newPage();
    await two.goto(server.url);
    await open(two, "Shared");
    await expect(projectName(two)).toHaveText("Shared");
    await rename(editor, "From one");
    await expect(saveStatus(editor)).toContainText("Saved");
    await rename(two, "From two");
    await expect(two.getByRole("dialog")).toContainText("changed in another window");
    expect(server.read("Shared").name).toBe("From one");
    await button(two, choice).click();
    await expect(projectName(two)).toHaveText(result);
    await expect(saveStatus(two)).toContainText("Saved");
    expect(server.read("Shared").name).toBe(result);
  });
}

test("switching projects right after a change loses nothing", async ({ editor, server }) => {
  await create(editor, "First");
  await rename(editor, "First changed");
  await create(editor, "Second");
  expect(server.read("First").name).toBe("First changed");
  await rename(editor, "Second changed");
  await open(editor, "First changed");
  await expect(projectName(editor)).toHaveText("First changed");
  expect(server.read("Second").name).toBe("Second changed");
});

test("100 random actions keep the screen and the file in step", async ({ editor, server }) => {
  await create(editor, "Bot");
  const past: string[] = [], future: string[] = [];
  let now = "Bot", seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 100; i++) {
    const roll = random();
    if (roll < 0.4) {
      await rename(editor, `Name ${i}`);
      past.push(now); now = `Name ${i}`; future.length = 0;
    } else if (roll < 0.65) {
      await editor.keyboard.press("Control+z");
      if (past.length) { future.push(now); now = past.pop()!; }
    } else if (roll < 0.85) {
      await editor.keyboard.press("Control+y");
      if (future.length) { past.push(now); now = future.pop()!; }
    } else if (roll < 0.95) await editor.keyboard.press("Control+s");
    else await editor.keyboard.press("g");
    await expect(projectName(editor)).toHaveText(now);
  }
  await editor.keyboard.press("Control+s");
  await expect(saveStatus(editor)).toContainText("Saved");
  expect(server.read("Bot").name).toBe(now);
});

test("rescued changes go to the original, not to a backup copy", async ({ editor, server, context }) => {
  await create(editor, "Original");
  await expect(saveStatus(editor)).toContainText("Saved");
  cpSync(path.join(server.projects, "Original"), path.join(server.projects, "Backup copy"), { recursive: true });
  await blockSaves(editor);
  await rename(editor, "Rescued");
  await editor.close({ runBeforeUnload: false });
  const again = await context.newPage();
  await again.goto(server.url);
  await open(again, "Backup copy");
  await expect(saveStatus(again)).toContainText("Saved");
  await expect(projectName(again)).toHaveText("Original");
  await again.keyboard.press("Control+o");
  await again.getByRole("dialog").getByRole("button", { name: "Original" }).filter({ hasNotText: "Backup copy" }).click();
  await expect(projectName(again)).toHaveText("Rescued");
  await expect(saveStatus(again)).toContainText("Saved");
  expect(server.read("Original").name).toBe("Rescued");
  expect(server.read("Backup copy").name).toBe("Original");
});

test("an unanswered 'two versions' question survives the window closing", async ({ editor, server, context }) => {
  await create(editor, "Pair");
  const two = await context.newPage();
  await two.goto(server.url);
  await open(two, "Pair");
  await expect(projectName(two)).toHaveText("Pair");
  await rename(editor, "One");
  await expect(saveStatus(editor)).toContainText("Saved");
  await rename(two, "Two");
  await button(two, "Decide later").click();
  await rename(editor, "One again");
  await expect(saveStatus(editor)).toContainText("Saved");
  await two.close({ runBeforeUnload: false });
  const three = await context.newPage();
  await three.goto(server.url);
  await open(three, "One again");
  await expect(three.getByRole("dialog")).toContainText("changed in another window");
  await expect(projectName(three)).toHaveText("Two");
  await button(three, "Keep this window's version").click();
  await expect(saveStatus(three)).toContainText("Saved");
  expect(server.read("Pair").name).toBe("Two");
});

test("a question never replaces a dialog being typed in", async ({ editor, server, context }) => {
  await create(editor, "Typing");
  const two = await context.newPage();
  await two.goto(server.url);
  await open(two, "Typing");
  await expect(projectName(two)).toHaveText("Typing");
  await rename(editor, "Changed");
  await expect(saveStatus(editor)).toContainText("Saved");
  await two.route("**/api/projects/**", async (r) => { if (r.request().method() === "PUT") await new Promise((d) => setTimeout(d, 800)); await r.continue(); });
  await rename(two, "Mine");
  await two.keyboard.press("Alt+n");
  await two.getByLabel("Project name").fill("Half typed");
  await expect(saveStatus(two)).toContainText("two versions");
  await expect(two.getByLabel("Project name")).toHaveValue("Half typed");
  await two.keyboard.press("Escape");
  await expect(two.getByRole("dialog")).toContainText("changed in another window");
});

test("refreshing during a save does not invent a second window", async ({ editor, server }) => {
  await create(editor, "Refresh");
  // The save reaches the file, but its reply never gets back.
  await editor.route("**/api/projects/**", async (r) => { if (r.request().method() === "PUT") await r.fetch(); else await r.continue(); });
  await rename(editor, "First edit");
  await expect.poll(() => server.read("Refresh").name).toBe("First edit");
  await rename(editor, "Second edit");
  await editor.unrouteAll({ behavior: "ignoreErrors" });
  editor.on("dialog", (d) => d.accept());
  await editor.reload();
  await expect(projectName(editor)).toHaveText("Second edit");
  await expect(saveStatus(editor)).toContainText("Saved");
  await expect(editor.getByRole("dialog")).toHaveCount(0);
  expect(server.read("Refresh").name).toBe("Second edit");
});

test("folder renamed while open: save as a new project", async ({ editor, server, allowErrors }) => {
  allowErrors.value = true;
  await create(editor, "Moved");
  renameSync(path.join(server.projects, "Moved"), path.join(server.projects, "Elsewhere"));
  await rename(editor, "Kept");
  await expect(editor.getByRole("dialog")).toContainText("cannot be found");
  await button(editor, "Save as a new project").click();
  await expect(saveStatus(editor)).toContainText("Saved");
  expect(server.read("Kept").name).toBe("Kept");
  await editor.keyboard.press("Control+z");
  await expect(projectName(editor)).toHaveText("Moved");
  await expect(saveStatus(editor)).toContainText("Saved");
  expect(server.read("Kept").name).toBe("Moved");
});

test("folder renamed while open: close, then changes return with the folder", async ({ editor, server, allowErrors, context }) => {
  allowErrors.value = true;
  await create(editor, "Moved");
  renameSync(path.join(server.projects, "Moved"), path.join(server.projects, "Elsewhere"));
  await rename(editor, "Kept");
  await button(editor, "Close project").click();
  await expect(projectName(editor)).toHaveText("No project open");
  await editor.close();
  const again = await context.newPage();
  await again.goto(server.url);
  await open(again, "Moved");
  await expect(projectName(again)).toHaveText("Kept");
  await expect(saveStatus(again)).toContainText("Saved");
  expect(server.read("Elsewhere").name).toBe("Kept");
});

test("two projects cannot get the same name by accident", async ({ editor, allowErrors }) => {
  allowErrors.value = true; // The browser logs the server's refusal, which is what we want here.
  await create(editor, "Goa trip");
  await create(editor, "Other");
  await editor.keyboard.press("F2");
  await editor.getByLabel("New name").fill("goa trip");
  await editor.keyboard.press("Enter");
  await expect(editor.getByRole("alert")).toContainText("already have a project");
  await editor.keyboard.press("Escape");
  await editor.keyboard.press("Alt+n");
  await editor.getByLabel("Project name").fill("Goa trip");
  await editor.keyboard.press("Enter");
  await expect(editor.getByRole("alert")).toContainText("already have a project");
});
