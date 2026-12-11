import { defineConfig } from "@playwright/test";
import { executable } from "../../bench/navigateur.mjs";

// Banc de mesure : long, hors CI, lancé par `make perf`.
export default defineConfig({
  testDir: ".",
  testMatch: "*.perf.mjs",
  timeout: 3_600_000,
  workers: 1,
  reporter: "list",
  use: {
    browserName: "chromium",
    headless: true,
    launchOptions: { executablePath: executable() },
    viewport: { width: 1440, height: 900 },
  },
});
