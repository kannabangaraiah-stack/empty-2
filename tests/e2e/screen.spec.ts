import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { button, create, expect, open, projectName, saveStatus, test } from "./editor";

const TRACKS = ["Captions", ...["Video", "Voice", "Audio"].flatMap((n) => [1, 2, 3].map((i) => `${n} ${i}`))];

async function noAxeProblems(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" | ")}`)).toEqual([]);
}

test("shows every area, and the tracks in the right order", async ({ editor }) => {
  for (const check of [0, 1]) {
    for (const name of ["Library", "Preview", "Clip settings", "Timeline"]) await expect(editor.getByRole("heading", { name })).toBeVisible();
    expect((await editor.locator(".track-name").allTextContents()).map((t) => t.trim())).toEqual(TRACKS);
    await expect(editor.locator(".track").first()).toContainText("Captions arrive in Round 3");
    if (!check) await create(editor, "Tracks");
  }
});

test("buttons that cannot be used say why, and unfinished areas say so", async ({ editor }) => {
  await create(editor, "Honest");
  for (const [name, reason] of [
    ["Play", "Add something to the timeline first."], ["Export", "Add something to the timeline first."], ["Delete", "Click a clip on the timeline first."],
    ["Paste", "Copy a clip first."], ["Undo", "There is nothing to undo."],
  ]) {
    await expect(button(editor, name)).toHaveAttribute("aria-disabled", "true");
    await button(editor, name).click({ force: true });
    await expect(editor.getByRole("status")).toHaveText(`${name}: ${reason}`);
  }
  for (const tab of ["Presets", "Text", "Sounds"]) {
    await editor.getByRole("tab", { name: tab }).click();
    await expect(editor.getByRole("tabpanel")).toContainText("later round");
  }
});

test("every button has an icon, words and an explanation", async ({ editor }) => {
  await create(editor, "Buttons");
  for (const b of await editor.locator("button.tool").all()) {
    await b.scrollIntoViewIfNeeded();
    await expect(b.locator("svg")).toHaveCount(1);
    expect((await b.innerText()).trim()).not.toBe("");
    await b.hover({ force: true });
    await expect(editor.getByRole("tooltip")).toBeVisible();
  }
});

for (const [width, height] of [[1024, 600], [1366, 650], [1920, 950]]) {
  test(`nothing is cut off or overlapping at ${width}x${height}`, async ({ editor }) => {
    await editor.setViewportSize({ width, height });
    const check = async () => {
      const problems = await editor.evaluate(() => {
        const out: string[] = [];
        if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) out.push("page scrolls");
        for (const el of document.querySelectorAll("button, .project, .save, .time")) {
          if (el.closest(".tracks")) continue; // The timeline scrolls, so parts of it may be out of view.
          const r = el.getBoundingClientRect();
          if (!r.width) continue; // Not shown at this size.
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          if (!el.contains(top)) out.push(`covered: ${el.textContent}`);
          if (parseFloat(getComputedStyle(el).fontSize) < 14) out.push(`tiny: ${el.textContent}`);
        }
        return out;
      });
      expect(problems).toEqual([]);
    };
    await check();
    await create(editor, "A project with a really very long name that goes on and on for eighty letters");
    await check();
  });
}

test("keyboard only: make, rename, undo, close and reopen", async ({ editor }) => {
  const tabTo = async (name: string) => {
    for (let i = 0; i < 90; i++) {
      await editor.keyboard.press("Tab");
      if ((await editor.evaluate(() => document.activeElement?.textContent?.trim())) === name) {
        const outline = await editor.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
        expect(outline).toBe("solid");
        return;
      }
    }
    throw new Error(`Could not reach ${name} with Tab`);
  };
  await tabTo("New");
  await editor.keyboard.press("Enter");
  await editor.keyboard.type("Keys");
  await editor.keyboard.press("Enter");
  await expect(projectName(editor)).toHaveText("Keys");
  await tabTo("Rename");
  await editor.keyboard.press("Space");
  await editor.keyboard.type("Keys 2");
  await editor.keyboard.press("Enter");
  await expect(projectName(editor)).toHaveText("Keys 2");
  await expect(button(editor, "Rename")).toBeFocused();
  await tabTo("Undo");
  await editor.keyboard.press("Enter");
  await expect(projectName(editor)).toHaveText("Keys");
  await expect(saveStatus(editor)).toContainText("Saved");
  await editor.reload();
  await editor.keyboard.press("Control+o");
  await editor.keyboard.press("Escape");
  await expect(editor.getByRole("dialog")).toHaveCount(0);
  await open(editor, "Keys");
  await expect(projectName(editor)).toHaveText("Keys");
});

test("closing a dialog gives focus back without popping up an explanation", async ({ editor }) => {
  await button(editor, "New").last().click(); // On the "Start here" card, which then disappears.
  await editor.keyboard.type("Focus");
  await editor.keyboard.press("Enter");
  await expect(projectName(editor)).toHaveText("Focus");
  await expect(editor.getByRole("group", { name: "Timeline tracks" })).toBeFocused(); // Ready for editing.
  await editor.mouse.move(700, 300);
  await expect(editor.getByRole("tooltip")).toHaveCount(0);
  await editor.keyboard.press("Tab");
  await expect(editor.getByRole("tooltip")).toHaveCount(1);
});

test("shortcuts do not interfere with typing", async ({ editor }) => {
  await editor.keyboard.press("Alt+n");
  await editor.keyboard.type("Go gg");
  await expect(editor.getByLabel("Project name")).toHaveValue("Go gg");
  await expect(button(editor, "Safe zone")).toHaveAttribute("aria-pressed", "false");
  await editor.getByLabel("Project name").fill("  ");
  await editor.keyboard.press("Enter");
  await expect(editor.getByRole("alert")).toHaveText("Please type a name for the project.");
});

test("no accessibility problems on any screen", async ({ editor, server, page }) => {
  await noAxeProblems(editor);
  await editor.keyboard.press("Alt+n");
  await noAxeProblems(editor);
  await editor.keyboard.press("Escape");
  await create(editor, "Axe");
  await editor.keyboard.press("g");
  await button(editor, "Undo").hover({ force: true });
  await noAxeProblems(editor);
  await editor.keyboard.press("Control+o");
  await expect(editor.getByText("Projects are kept in")).toBeVisible();
  await noAxeProblems(editor);
  await editor.keyboard.press("Escape");
  await editor.getByRole("tab", { name: "Media" }).hover();
  for (const tab of ["Presets", "Text", "Sounds"]) {
    await editor.getByRole("tab", { name: tab }).click();
    await noAxeProblems(editor);
  }
  await page.goto(`${server.url}/handbook`);
  await noAxeProblems(page);
});

test("never contacts the internet", async ({ editor, server, context }) => {
  const outside: string[] = [];
  context.on("request", (r) => !r.url().startsWith(server.url) && !r.url().startsWith("data:") && outside.push(r.url()));
  await editor.reload();
  await create(editor, "Local");
  const [handbook] = await Promise.all([context.waitForEvent("page"), button(editor, "Handbook").click()]);
  await expect(handbook.getByRole("heading", { level: 1 })).toHaveText("my-editor handbook");
  expect(outside).toEqual([]);
});
