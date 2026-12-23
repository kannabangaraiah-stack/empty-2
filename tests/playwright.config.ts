import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// Used by the cloud computer that builds my-editor. Elsewhere Playwright finds its own browser.
const cloudBrowser = "/opt/pw-browsers/chromium";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 4,
  timeout: 30_000,
  expect: { timeout: 6000 },
  reporter: "list",
  use: {
    viewport: { width: 1366, height: 650 },
    actionTimeout: 5000,
    launchOptions: existsSync(cloudBrowser) ? { executablePath: cloudBrowser } : {},
  },
});
