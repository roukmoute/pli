// Le navigateur efface la base IndexedDB entre deux ouvertures : Pli repart du serveur.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { attendreLignes, preparerBoite } from "./stockage.mjs";

const base = process.argv[2];
const adresse = preparerBoite();
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage();
  page.setDefaultTimeout(12000);
  await connecter(page, base, adresse, adresse, true);
  await attendreLignes(page, (toutes) =>
    toutes.some((l) => l.groupe === "vue"),
  );
  // Une réponse JSON de la même origine : aucune page du webmail ne tient la base ouverte.
  await page.goto(new URL("/api/v1/health", base).href);
  await page.evaluate(
    () =>
      new Promise((fin, refus) => {
        const demande = indexedDB.deleteDatabase("pli-courrier");
        demande.onsuccess = () => fin();
        demande.onerror = () => refus(demande.error);
        demande.onblocked = () => refus(new Error("Base encore ouverte."));
      }),
  );
  await page.goto(new URL("/reception", base).href);
  await page.getByRole("heading", { name: "Réception", exact: true }).waitFor();
  const fils = page.getByRole("button", {
    name: /Lettre lourde|Fil hors ligne/,
  });
  await fils.nth(5).waitFor();
  const annonce = page.getByText(
    "Le navigateur a effacé les copies gardées sur cet appareil. Pli relit le courrier depuis le serveur.",
  );
  await annonce.waitFor();
  // Le cache recommence à garder la liste lue.
  await attendreLignes(page, (toutes) =>
    toutes.some((l) => l.groupe === "vue"),
  );
  console.log(
    JSON.stringify({
      effacements: await annonce.count(),
      fils: await fils.count(),
      erreurs: await page.getByRole("alert").count(),
    }),
  );
} finally {
  await navigateur.close();
}
