// « Aucun résultat » rappelle le périmètre et les critères ; l’élargissement à tous les
// dossiers retrouve la lettre, et le panneau avancé y ajoute un critère retirable.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { attendreRapports, dossiers } from "./recherche-outils.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./recherche_avancee.py", import.meta.url));
const { boite } = JSON.parse(
  execFileSync("python3", ["-B", outil, "--ecran"], { encoding: "utf8" }),
);
const navigateur = await ouvrirNavigateur();
try {
  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, boite, boite);
  await attendreRapports(page, base, "rapport", 1);
  const projets = (await dossiers(page, base)).Projets;
  await page.goto(
    new URL(`/recherche?requete=rapport&perimetre=dossier%2F${projets}&pieces=1`, base).href,
  );
  const phrase = page.getByText(
    "Aucun résultat dans Projets pour « rapport », avec une pièce jointe.",
    { exact: true },
  );
  await phrase.waitFor();
  const explique = await phrase.count();
  await page.getByRole("button", { name: "Chercher dans tous les dossiers" }).click();
  const ligne = page.getByRole("button", { name: /Rapport divers/ });
  await ligne.waitFor();
  const elargi = await ligne.count();
  await page.getByRole("form", { name: "Recherche avancée" }).waitFor();
  await page.getByLabel("Destinataire", { exact: true }).fill("lea");
  const reponse = page.waitForResponse((r) => r.url().includes("destinataire=lea"));
  await page.getByRole("button", { name: "Appliquer les critères" }).click();
  await reponse;
  await page
    .getByRole("button", { name: "Retirer le critère Destinataire « lea »" })
    .waitFor();
  await ligne.waitFor();
  const criteres = await page
    .getByRole("list", { name: "Critères appliqués" })
    .getByRole("listitem")
    .count();
  const garde = await ligne.count();
  console.log(JSON.stringify({ explique, elargi, criteres, garde }));
} finally {
  await navigateur.close();
}
