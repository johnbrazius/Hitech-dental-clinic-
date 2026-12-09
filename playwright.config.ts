import fs from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// Use a pre-installed Chromium when present (CI images), else Playwright's own.
const systemChromium = "/opt/pw-browsers/chromium";
const launchOptions = fs.existsSync(systemChromium) && fs.statSync(systemChromium).isFile() ? { executablePath: systemChromium } : {};

// Run via `npm run test:e2e` (starts the database, API stubs and the app first).
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:3100", trace: "off", launchOptions },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
});
