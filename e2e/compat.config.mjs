import { defineConfig } from "@playwright/test";
import { executable } from "../bench/navigateur.mjs";

// Les parcours de compatibilité passent sur trois moteurs et deux tailles d’écran.
const MOTEURS = {
  chromium: { browserName: "chromium", launchOptions: { executablePath: executable() } },
  firefox: { browserName: "firefox" },
  webkit: { browserName: "webkit" },
};
const TAILLES = {
  telephone: { viewport: { width: 390, height: 844 }, hasTouch: true },
  bureau: { viewport: { width: 1440, height: 900 } },
};

export default defineConfig({
  testDir: ".",
  testMatch: "compat.spec.mjs",
  timeout: 240_000,
  workers: 1,
  expect: { timeout: 15_000 },
  // Le relais HTTPS du parcours présente un certificat jetable.
  use: { headless: true, ignoreHTTPSErrors: true },
  projects: Object.entries(MOTEURS).flatMap(([moteur, navigateur]) =>
    Object.entries(TAILLES).map(([taille, ecran]) => ({
      name: `${moteur}-${taille}`,
      // Firefox ne simule pas un appareil mobile : il garde la taille et le toucher.
      use: {
        ...navigateur,
        ...ecran,
        isMobile: taille === "telephone" && moteur !== "firefox",
      },
    })),
  ),
});
