// Sonde d’acceptation de la carte « Trier les nouveaux expéditeurs en lignes compactes, avec
// aperçu » : trois expéditeurs jamais vus tiennent chacun sur une ligne compacte, en bureau
// comme en 390 × 844, sans débordement. Un clic déplie la lettre HTML sous sa ligne, sans
// contacter son image distante ni la marquer lue ; un second la replie. « Oui » accepte vers
// la Réception, la flèche vers le Flux, « Non » refuse.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const image = readFileSync(new URL("./fixtures/timbre.png", import.meta.url));
let distantes = 0;
const temoin = createServer((_req, res) => {
  distantes++;
  res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
  res.end(image);
});
await new Promise((resolve) => temoin.listen(0, "127.0.0.1", resolve));
temoin.unref();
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
  banc("expediteurs", adresse, String(temoin.address().port));
  for (let essai = 0; (await api("screener")).senders.length < 3; essai++) {
    if (essai > 150) throw new Error("Les trois expéditeurs n’arrivent pas au tri.");
    await pause(200);
  }
  await page.goto(new URL("/nouveaux-expediteurs", base).href);
  const lignes = page.locator("main article");
  await lignes.nth(2).waitFor();
  const hauteurs = () =>
    lignes.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
  const bureau = await hauteurs();
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await hauteurs();
  const debordements = Number(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  writeFileSync(
    join(process.env.TMPDIR ?? tmpdir(), "tri-compact-hauteurs.json"),
    JSON.stringify({ bureau, mobile }),
  );

  const article = (qui) => page.getByRole("article", { name: `${qui}@recette.test`, exact: true });
  const jardin = article("jardin");
  const lettre = jardin.getByRole("button", { name: /^Semis de printemps/ });
  await lettre.click();
  const cadre = jardin.frameLocator('iframe[title="Contenu du message"]');
  await cadre.locator(".accroche").waitFor();
  const apercus = await jardin.locator('iframe[title="Contenu du message"]').count();
  const contactees = distantes;
  const actions = await jardin.getByRole("button", { name: /^(Répondre|Marquer comme lu)$/ }).count();
  const enAttente = await api("screener?details=true");
  const non_lues = Number(
    enAttente.expediteurs.find((e) => e.adresse === "jardin@recette.test").messages[0].non_lu,
  );
  await lettre.click();
  await jardin.locator("iframe").waitFor({ state: "detached" });
  const repliees = Number((await lettre.getAttribute("aria-expanded")) === "false");

  await page.getByRole("button", { name: "Tout vider…" }).click();
  const confirmation = page.getByRole("dialog");
  await confirmation.getByRole("button", { name: "Retour au tri" }).click();
  const conserves = (await api("screener")).senders.length;

  const decision = () =>
    page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/screener/decisions") && r.request().method() === "POST",
    );
  let enregistree = decision();
  await jardin.getByRole("button", { name: "Oui", exact: true }).click();
  await enregistree;
  enregistree = decision();
  await article("club").getByRole("button", { name: "Accepter vers" }).click();
  await article("club").getByRole("button", { name: "Flux", exact: true }).click();
  await enregistree;
  enregistree = decision();
  await article("promo").getByRole("button", { name: "Non", exact: true }).click();
  await enregistree;
  const decisions = (await api("screener/historique?details=true")).expediteurs;
  const compter = (etat, destination) =>
    decisions.filter(
      (e) => e.etat === etat && (destination === undefined || e.destination === destination),
    ).length;
  console.log(
    JSON.stringify({
      lignes: bureau.length,
      compactes: bureau.filter((h) => h <= 100).length,
      mobiles: mobile.filter((h) => h <= 150).length,
      debordements,
      apercus,
      actions,
      conserves,
      distantes: contactees,
      non_lues,
      repliees,
      reception: compter("accepte", "reception"),
      flux: compter("accepte", "flux"),
      refuses: compter("refuse"),
    }),
  );
} finally {
  await navigateur.close();
}
