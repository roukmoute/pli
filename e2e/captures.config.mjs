import { defineConfig } from "@playwright/test";
import { executable } from "../bench/navigateur.mjs";

// La recette visuelle : chaque écran du cahier, aux trois formats, capturé sans écran.
export default defineConfig({
  testDir: ".",
  testMatch: "captures.spec.mjs",
  timeout: 300_000,
  workers: 1,
  expect: { timeout: 15_000 },
  use: {
    browserName: "chromium",
    headless: true,
    ignoreHTTPSErrors: true,
    // Un geste qui n’aboutit pas se signale vite, sans attendre la fin du parcours.
    actionTimeout: 20_000,
    launchOptions: { executablePath: executable() },
  },
});
