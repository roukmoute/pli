// Sonde d’acceptation de la clé manquante : chiffrer pour un correspondant sans clé
// publique nomme son adresse, et rien ne part avant une décision. Continuer à écrire
// garde le brouillon ; envoyer sans chiffrer remet la lettre en clair. La sonde rend ses
// observations en JSON.
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, boites, sources } from "./openpgp.mjs";
import { gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const { adresse, correspondant } = boites();
const TEXTE = "Réunion jeudi, salle 3.";

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(20000);
  await connecter(page, base, adresse, adresse);
  let envois = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/send")) envois++;
  });
  const geste = gestes(page, adresse);
  await geste.ecrire(correspondant, "Sans clé");
  await geste.saisir(TEXTE);
  await page.getByRole("button", { name: "Plus d’options", exact: true }).click();
  await page.getByRole("checkbox", { name: "Chiffrer", exact: true }).check();
  await page.keyboard.press("Escape");
  const fenetre = page.getByRole("dialog", { name: "Clé publique manquante" });
  await geste.bouton("Envoyer").click();
  await fenetre.getByRole("listitem").first().waitFor();
  const nommees = await fenetre.getByRole("listitem").allTextContents();
  await fenetre.getByRole("button", { name: "Continuer à écrire" }).click();
  await fenetre.waitFor({ state: "detached" });
  const avant = envois;
  // La décision explicite fait partir la lettre en clair.
  await geste.bouton("Envoyer").click();
  await fenetre.getByRole("button", { name: "Envoyer sans chiffrer" }).click();
  await geste.accepte();
  const [brut] = await sources(correspondant, 1);
  const source = brut.toString("utf8");
  // Une seule lettre arrive : celle de la décision.
  await pause(800);
  const recus = JSON.parse(banc("sources", correspondant)).length;
  console.log(
    JSON.stringify({
      nommees: nommees.filter((a) => a === correspondant).length,
      avant,
      recus,
      claires: Number(source.includes("salle 3") && !source.includes("PGP MESSAGE")),
    }),
  );
} finally {
  await navigateur.close();
}
