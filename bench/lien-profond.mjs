// Sonde d’acceptation : le lien profond d’une lettre passe par la connexion, rétablit la
// boîte de la session qui la lit et reste refusé à une boîte étrangère.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
// Trois boîtes jetables. Chacune a reçu « Plan de visite » de son propre correspondant.
const preparer = () =>
  execFileSync("python3", ["-B", chemin("./envoi.py"), "--preparer"], {
    encoding: "utf8",
  }).trim();
const [proprietaire, rattachee, etrangere] = [preparer(), preparer(), preparer()];
const jeton = proprietaire.slice("envoi-".length, proprietaire.indexOf("@"));
const SUJET = "Plan de visite";

const navigateur = await ouvrirNavigateur();
try {
  async function telephone() {
    const contexte = await navigateur.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await contexte.newPage();
    page.setDefaultTimeout(12000);
    return { contexte, page };
  }
  const api = (page, route, options) =>
    page.request.fetch(new URL(`/api/v1${route}`, base).href, options);
  const lettre = (page) => page.getByRole("heading", { name: SUJET, level: 1 });

  // La lettre, ouverte dans sa boîte, donne son lien profond.
  const source = await telephone();
  await connecter(source.page, base, proprietaire, proprietaire, true);
  await source.page.locator("main [data-fil]", { hasText: SUJET }).click();
  await lettre(source.page).waitFor();
  const lien = await source.page
    .locator("main a[href*='/message/']")
    .first()
    .getAttribute("href");
  const compte = (await (await api(source.page, "/session")).json()).account_id;
  await source.contexte.close();

  // Sans session, le lien passe par la connexion puis revient à la lettre.
  const moi = await telephone();
  await moi.page.goto(new URL(lien, base).href);
  await moi.page.getByLabel("Adresse de messagerie").fill(proprietaire);
  await moi.page.getByLabel("Secret de messagerie").fill(proprietaire);
  await moi.page.getByRole("button", { name: "Se connecter" }).click();
  await lettre(moi.page).waitFor();
  const apres_connexion = Number(new URL(moi.page.url()).pathname === lien);

  // Une seconde boîte rattachée devient celle de l’onglet : le lien rétablit la boîte
  // de la session qui lit la lettre.
  const ajout = await api(moi.page, "/accounts", {
    method: "POST",
    data: { address: rattachee, password: rattachee },
  });
  assert(ajout.ok(), await ajout.text());
  const { boites } = await (await api(moi.page, "/accounts")).json();
  const autre = boites.find((b) => b.adresse === rattachee).id;
  await moi.page.goto(new URL(`/reception?boite=${autre}`, base).href);
  await moi.page.getByRole("heading", { name: "Réception", level: 1 }).waitFor();
  await moi.page.goto(new URL(lien, base).href);
  await moi.page.waitForURL((url) => url.searchParams.has("boite"));
  await lettre(moi.page).waitFor();
  const arrivee = new URL(moi.page.url());
  const retablie = Number(
    arrivee.pathname === lien && arrivee.searchParams.get("boite") === String(compte),
  );
  await moi.contexte.close();

  // Une boîte étrangère ne lit jamais la lettre, même en désignant sa boîte.
  const autrui = await telephone();
  await connecter(autrui.page, base, etrangere, etrangere, true);
  await autrui.page.goto(new URL(lien, base).href);
  const indisponible = autrui.page.getByRole("alert").filter({ hasText: "Ce fil est indisponible." });
  await indisponible.waitFor();
  let autre_boite = (await lettre(autrui.page).count()) + (await autrui.page.getByText(jeton).count());
  await autrui.page.goto(new URL(`${lien}?boite=${compte}`, base).href);
  await autrui.page.getByRole("heading", { name: "Réception", level: 1 }).waitFor();
  autre_boite += (await lettre(autrui.page).count()) + (await autrui.page.getByText(jeton).count());
  const refus = Number(new URL(autrui.page.url()).pathname === "/reception");
  await autrui.contexte.close();

  console.log(JSON.stringify({ apres_connexion, retablie, autre_boite, refus }));
} finally {
  await navigateur.close();
}
