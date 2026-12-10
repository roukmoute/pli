// L’index n’a pas encore le texte des lettres non lues : il annonce sa couverture, et la
// recherche en ligne retrouve dans la messagerie celles dont le texte seul correspond,
// sans jamais rendre les lettres d’un autre compte.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { attendreRapports, chercher } from "./recherche-outils.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./recherche_avancee.py", import.meta.url));
const { boite, autre } = JSON.parse(
  execFileSync("python3", ["-B", outil, "--en-ligne"], { encoding: "utf8" }),
);
const navigateur = await ouvrirNavigateur();
try {
  const ailleurs = await navigateur.newContext();
  const pageAutre = await ailleurs.newPage();
  pageAutre.setDefaultTimeout(12000);
  await connecter(pageAutre, base, autre, autre);
  await attendreRapports(pageAutre, base, "compte", 1);
  await ailleurs.close();

  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  // La liste de la Réception ne lit aucune lettre : leur texte reste hors de l’index.
  await connecter(page, base, boite, boite);
  await attendreRapports(page, base, "compte", 3);
  const texte = { requete: "", texte: "tondeuse", perimetre: "reception" };
  const index = await chercher(page, base, texte);
  const complete = await chercher(page, base, { ...texte, en_ligne: "1" });
  const partout = await chercher(page, base, {
    requete: "tondeuse",
    perimetre: "tout",
    en_ligne: "1",
  });
  const enLigne = [complete, partout];
  console.log(
    JSON.stringify({
      index: index.resultats.length,
      lettres: index.couverture.lettres,
      textes: index.couverture.textes,
      en_ligne: complete.resultats.length,
      complete: enLigne.filter((r) => r.en_ligne === "complete").length,
      autres: enLigne
        .flatMap((r) => r.resultats)
        .filter((r) => /autre compte/.test(r.objet)).length,
    }),
  );
} finally {
  await navigateur.close();
}
