// Sonde d’acceptation de la carte « Régler les préférences de lecture et d’envoi » : la taille
// de page choisie par la boîte fixe sa première page de Réception. Une taille que
// l’administration fixe pour toute l’instance s’impose ensuite : l’écran des préférences la
// montre héritée et non modifiable, et le serveur refuse qu’on la change.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { administration } from "./administration.mjs";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
// Une boîte de vingt fils en Réception, comme pour la pagination.
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./pagination.py", import.meta.url))],
  { encoding: "utf8" },
).trim();
const AUCUN_CHOIX = {
  langue: null,
  fuseau: null,
  format_horaire: null,
  lignes_par_page: null,
  lu_a_l_ouverture: null,
  lecture_en_serie: null,
};

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const api = (chemin, options) =>
    page.request.fetch(new URL(`/api/v1${chemin}`, base).href, options);
  const fils = async (requete = "/views/reception") => {
    const liste = await (await api(requete)).json();
    return { liste, nombre: liste.nouveaux.length + liste.deja_vus.length };
  };
  // Les vingt fils sont importés avant toute mesure.
  for (let fin = Date.now() + 30000; ; ) {
    const { liste, nombre } = await fils("/views/reception?taille=100");
    if (!liste.couverture.import_en_cours && nombre === 20) break;
    if (Date.now() > fin) throw new Error("L’import des vingt fils n’a pas abouti.");
    await pause(100);
  }
  const defaut = (await fils()).nombre;

  // La boîte choisit sept fils par page depuis ses Réglages.
  await page.locator('header a[href="/compte"]').filter({ hasText: adresse }).click();
  await page.getByRole("link", { name: "Réglages", exact: true }).click();
  const champ = page.getByLabel("Fils par page", { exact: true });
  await champ.fill("7");
  await page.getByRole("button", { name: "Enregistrer les préférences" }).click();
  await page.getByText("Préférences enregistrées.", { exact: true }).waitFor();
  const choisis = (await fils()).nombre;

  // L’administration fixe cinq fils par page pour toute l’instance.
  const admin = administration(page, base);
  const instance = await admin.json("/preferences");
  const fixation = await admin.ecrire("PUT", "/preferences", {
    ...instance,
    lignes_par_page: { valeur: 5, modifiable: false },
  });
  if (fixation.status() !== 200) throw new Error(await fixation.text());
  const imposes = (await fils()).nombre;

  // Rouvert, l’écran des préférences montre la taille héritée, sans la laisser changer.
  await page.reload();
  await champ.waitFor();
  const origine = await page
    .locator(`[id="${await champ.getAttribute("aria-describedby")}"]`)
    .textContent();
  const fige = Number(
    (await champ.isDisabled()) &&
      (await champ.inputValue()) === "" &&
      (await champ.getAttribute("placeholder")) === "5" &&
      origine === "Fixé par l’administration · Prend effet à la prochaine session",
  );
  const refus = await api("/preferences", {
    method: "PUT",
    data: { ...AUCUN_CHOIX, lignes_par_page: 9 },
  });
  const refuse = Number(
    refus.status() === 422 && (await refus.json()).code === "reglage_verrouille",
  );
  console.log(JSON.stringify({ defaut, choisis, imposes, fige, refuse }));
} finally {
  await navigateur.close();
}
