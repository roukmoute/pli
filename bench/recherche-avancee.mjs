// Les critères avancés se combinent : destinataire, présence d’une pièce et jours de
// réception, dans un dossier seul, avec ses sous-dossiers ou dans tous les dossiers.
// Les lettres d’un autre compte n’y apparaissent jamais.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { attendreRapports, chercher, dossiers } from "./recherche-outils.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./recherche_avancee.py", import.meta.url));
const { boite, autre } = JSON.parse(
  execFileSync("python3", ["-B", outil, "--arbre"], { encoding: "utf8" }),
);
const navigateur = await ouvrirNavigateur();
try {
  // L’autre compte rattache sa boîte : son rapport entre dans le même index.
  const ailleurs = await navigateur.newContext();
  const pageAutre = await ailleurs.newPage();
  pageAutre.setDefaultTimeout(12000);
  await connecter(pageAutre, base, autre, autre);
  await attendreRapports(pageAutre, base, "rapport", 1);
  await ailleurs.close();

  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, boite, boite);
  await attendreRapports(page, base, "rapport", 7);
  const projets = `dossier/${(await dossiers(page, base)).Projets}`;
  const criteres = {
    requete: "",
    destinataire: "lea",
    pieces: "1",
    depuis: String(Date.UTC(2026, 2, 1) / 1000),
    avant: String(Date.UTC(2026, 3, 1) / 1000),
  };
  const vus = [];
  const nombre = async (parametres) => {
    const { resultats } = await chercher(page, base, parametres);
    vus.push(...resultats);
    return resultats.length;
  };
  const rapports = await nombre({ requete: "rapport", perimetre: projets, sous_dossiers: "1" });
  const dossier = await nombre({ ...criteres, perimetre: projets });
  const arbre = await nombre({ ...criteres, perimetre: projets, sous_dossiers: "1" });
  const tout = await nombre({ ...criteres, perimetre: "tout" });
  const autres = vus.filter((r) => /autre compte/.test(r.objet)).length;
  console.log(JSON.stringify({ rapports, dossier, arbre, tout, autres }));
} finally {
  await navigateur.close();
}
