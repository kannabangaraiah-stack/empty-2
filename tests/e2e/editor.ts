import { test as base, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "../..");
export const python = path.join(root, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

/** A real my-editor server with its own empty projects folder, which tests can crash and restart. */
export class Server {
  readonly projects = mkdtempSync(path.join(tmpdir(), "my-editor-test-"));
  private process?: ChildProcess;
  constructor(readonly port: number) {}
  get url() { return `http://127.0.0.1:${this.port}`; }

  async start() {
    this.process = spawn(python, ["-m", "backend.server", "--port", `${this.port}`], {
      cwd: root, stdio: "inherit", env: { ...process.env, MY_EDITOR_PROJECTS: this.projects },
    });
    await expect.poll(() => fetch(`${this.url}/api/health`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  }
  /** Stops at once with no chance to tidy up, like a power cut. */
  async crash() {
    const stopped = new Promise((done) => this.process!.once("exit", done));
    this.process!.kill("SIGKILL");
    await stopped;
  }
  read(folder: string) { return JSON.parse(readFileSync(path.join(this.projects, folder, "project.json"), "utf8")); }
}

export const test = base.extend<{ server: Server; editor: Page; allowErrors: { value: boolean } }>({
  allowErrors: async ({}, use) => use({ value: false }),
  server: async ({}, use, info) => {
    const server = new Server(Number(process.env.TEST_PORT ?? 9100) + info.parallelIndex);
    await server.start();
    await use(server);
    await server.crash();
    rmSync(server.projects, { recursive: true, force: true });
  },
  // The page, opened. Any error or warning in the browser fails the test.
  editor: async ({ page, server, allowErrors }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => ["error", "warning"].includes(m.type()) && !m.text().includes("willReadFrequently") && errors.push(m.text()));
    await page.goto(server.url);
    await use(page);
    if (!allowErrors.value) expect(errors).toEqual([]);
  },
});
export { expect };

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const saveStatus = (page: Page) => page.getByTestId("save-status");
export const projectName = (page: Page) => page.locator(".topbar .project");

export async function create(page: Page, name: string) {
  await page.keyboard.press("Alt+n");
  await page.getByLabel("Project name").fill(name);
  await page.keyboard.press("Enter");
  await expect(projectName(page)).toHaveText(name);
  await expect(page.getByLabel("Project name")).toHaveCount(0);
}
export async function rename(page: Page, name: string) {
  await page.keyboard.press("F2");
  await page.getByLabel("New name").fill(name);
  await page.keyboard.press("Enter");
  await expect(projectName(page)).toHaveText(name);
  await expect(page.getByLabel("New name")).toHaveCount(0);
}
/** From now on, saves from this page reach nobody, so its changes exist only in the browser. */
export const blockSaves = (page: Page) =>
  page.route("**/api/projects/**", (r) => (r.request().method() === "PUT" ? new Promise(() => {}) : r.continue()));
export async function open(page: Page, name: string) {
  await page.keyboard.press("Control+o");
  await page.getByRole("dialog").getByRole("button", { name }).click();
}
