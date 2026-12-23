import { writeFileSync } from "node:fs";
import path from "node:path";
import { button, create, expect, open, projectName, rename, saveStatus, test } from "./editor";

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
  await editor.route("**/api/projects/**", (r) => (r.request().method() === "PUT" ? new Promise(() => {}) : r.continue()));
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
