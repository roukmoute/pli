// Sonde d’acceptation de la carte « Remonter en tête des Déjà vus un fil auquel j’ai
// répondu » : la réponse classée dans Sent vaut lecture de la lettre plus ancienne restée
// non lue, donne sa date au fil et le place en tête des Déjà vus. Marqué non lu, le fil
// revient dans les Nouveaux.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./fil-repondu.py", import.meta.url))],
  { encoding: "utf8" },
).trim();
const OBJET = "Commande de tasses";

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse, true);
  const api = async (chemin) => {
    const reponse = await page.request.get(new URL(`/api/v1${chemin}`, base).href);
    assert.equal(reponse.status(), 200, chemin);
    return reponse.json();
  };
  // L’import est fini quand la Réception compte ses trois fils et Sent sa réponse.
  const importe = async () => {
    const { folders } = await api("/folders");
    const envoyes = folders.find((dossier) => dossier.role === "sent");
    if (!envoyes) return false;
    const [reception, sent] = await Promise.all([
      api("/views/reception"),
      api(`/folders/${envoyes.id}/messages`),
    ]);
    return reception.total === 3 && sent.total === 1 && !reception.couverture.import_en_cours;
  };
  const fin = Date.now() + 30000;
  while (!(await importe())) {
    assert(Date.now() < fin, "La boîte n’a pas fini son import.");
    await page.waitForTimeout(250);
  }
  const lignes = (section) =>
    page.locator(`[data-section="${section}"] [data-fil]`).allTextContents();
  // Rang du fil dans cette section, à partir de 1, ou 0 s’il n’y figure pas.
  const rang = async (section) =>
    (await lignes(section)).findIndex((texte) => texte.includes(OBJET)) + 1;
  const relire = async () => {
    await page.reload();
    await page.getByRole("heading", { name: "Réception", exact: true }).waitFor();
    await page.locator("[data-fil]").nth(2).waitFor();
  };

  await relire();
  const nouveaux = (await lignes("nouveaux")).filter((texte) => texte.includes(OBJET)).length;
  const vus = await rang("deja_vus");
  const date = await page
    .locator("[data-fil]", { hasText: OBJET })
    .locator("time")
    .getAttribute("datetime");
  const jour = new Date(date).getUTCDate();

  // Marqué non lu, le fil n’a plus de lettre reçue lue : il revient dans les Nouveaux.
  const envoi = page.waitForResponse(
    (r) => r.url().endsWith("/operations") && r.request().method() === "POST",
  );
  await page.getByRole("checkbox", { name: new RegExp(OBJET) }).check();
  await page.getByRole("button", { name: "Marquer comme non lu", exact: true }).click();
  assert.equal((await envoi).status(), 200);
  await page.waitForFunction(
    () =>
      !document.querySelector("[data-attente]") &&
      !document.querySelector("main")?.textContent.includes("En attente"),
  );
  await relire();
  const retour = await rang("nouveaux");

  console.log(JSON.stringify({ nouveaux, vus, jour, retour }));
} finally {
  await navigateur.close();
}
