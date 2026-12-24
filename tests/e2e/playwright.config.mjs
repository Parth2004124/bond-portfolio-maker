import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  timeout: 60_000,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: "http://127.0.0.1:4173" },
  webServer: [
    { command: "node serve.mjs 4173", url: "http://127.0.0.1:4173/docs/index.html", reuseExistingServer: !process.env.CI },
    // the private app, serving the universe its feeds read on 24 Dec 2026, with nothing fetched
    { command: "python3 -m bondmaker.app --port 8766 --home test-results/app-home --fixture tests/fixtures/live/universe-2026-12-24.json",
      cwd: "../..", url: "http://127.0.0.1:8766/app/ui/app.css", reuseExistingServer: !process.env.CI },
  ],
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Desktop Chrome"], viewport: { width: 375, height: 800 } } },
  ],
});
