// Sonde d’acceptation de la carte « Revenir à la Réception après les nouveaux expéditeurs » :
// ouverte depuis la Réception, la page y revient par « Terminé », au clavier ; ouverte
// directement, elle rejoint la Réception. Le dernier expéditeur trié, la page rend la
// Réception et annonce le tri terminé.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const banc = (...args) =>
  execFileSync(
    "python3",
    ["-B", fileURLToPath(new URL("./tri-compact.py", import.meta.url)), ...args],
    { encoding: "utf8" },
  ).trim();
const adresse = banc("boite");

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const api = async (chemin) =>
    (await page.request.get(new URL(`/api/v1/${chemin}`, base).href)).json();
  await connecter(page, base, adresse, adresse);
  await page.getByRole("button", { name: "Menu", exact: true }).waitFor();
  // L’image distante de la lettre HTML n’est jamais demandée : le port ne sert pas.
  banc("expediteurs", adresse, "9");
  for (let essai = 0; (await api("screener")).senders.length < 3; essai++) {
    if (essai > 150) throw new Error("Les trois expéditeurs n’arrivent pas au tri.");
    await pause(200);
  }
  const enReception = async () => {
    await page.getByRole("heading", { name: "Réception", exact: true, level: 1 }).waitFor();
    return Number(["/", "/reception"].includes(new URL(page.url()).pathname));
  };
  const ouvrirLeTri = async () => {
    await page.getByRole("button", { name: /^Nouveaux expéditeurs/ }).click();
    await page.getByRole("heading", { name: "Nouveaux expéditeurs", level: 1 }).waitFor();
    await page.locator("main article").nth(2).waitFor();
  };
  const termine = page.getByRole("button", { name: "Terminé", exact: true });

  await ouvrirLeTri();
  await termine.focus();
  await page.keyboard.press("Enter");
  const clavier = await enReception();

  await page.goto(new URL("/nouveaux-expediteurs", base).href);
  await page.locator("main article").nth(2).waitFor();
  await termine.click();
  await page.waitForURL((url) => url.pathname === "/reception");
  const directs = await enReception();

  await ouvrirLeTri();
  const article = (qui) => page.getByRole("article", { name: `${qui}@recette.test`, exact: true });
  await article("jardin").getByRole("button", { name: "Oui", exact: true }).click();
  await article("club").getByRole("button", { name: "Oui", exact: true }).click();
  await article("promo").getByRole("button", { name: "Non", exact: true }).click();
  const annonce = page.getByText("Tous les nouveaux expéditeurs sont triés.", { exact: true });
  await annonce.waitFor();
  const retours = await enReception();
  const annonces = await annonce.count();
  console.log(JSON.stringify({ clavier, directs, retours, annonces }));
} finally {
  await navigateur.close();
}
