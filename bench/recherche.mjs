// La recherche trouve les fils du bon compte par objet, expéditeur ou texte, page à
// page, et n’y mêle une lettre refusée au tri que si on le lui demande.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./recherche.py", import.meta.url));
const preparer = (...args) =>
  JSON.parse(execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }));
const { boite, autre } = preparer("--preparer");
const navigateur = await ouvrirNavigateur();
try {
  // L’autre compte rattache sa boîte : ses lettres entrent dans le même index.
  const ailleurs = await navigateur.newContext();
  const pageAutre = await ailleurs.newPage();
  pageAutre.setDefaultTimeout(12000);
  await connecter(pageAutre, base, autre, autre);
  await pageAutre.getByRole("button", { name: /Relevé de l’autre compte/ }).waitFor();
  await ailleurs.close();

  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, boite, boite);
  await page.getByRole("button", { name: /Relevé n°6/ }).waitFor();
  const api = (chemin) => new URL(`/api/v1${chemin}`, base).href;
  async function chercher(requete, suite = "") {
    const parametres = new URLSearchParams({ requete, perimetre: "reception" });
    const reponse = await page.request.get(api(`/search?${parametres}${suite}`));
    if (!reponse.ok()) throw new Error(`Recherche « ${requete} » : ${reponse.status()}`);
    return reponse.json();
  }
  const vus = [];
  const nombre = async (requete) => {
    const { resultats } = await chercher(requete);
    vus.push(...resultats);
    return resultats.length;
  };
  const objet = await nombre("chaudière");
  const expediteur = await nombre("plomberie");
  // Le texte d’une lettre rejoint l’index quand elle est lue.
  await page.getByRole("button", { name: /Nouvelles du jardin/ }).click();
  await page.getByTitle("Contenu du message").first().waitFor();
  const texte = await nombre("tondeuse");
  await nombre("cerisier");
  // Les relevés, deux fils par page, jusqu’au dernier curseur.
  const releves = new Set();
  let pages = 0;
  let curseur = "";
  do {
    const suite = `&taille=2${curseur ? `&curseur=${curseur}` : ""}`;
    const tranche = await chercher("relevé", suite);
    pages += 1;
    for (const resultat of tranche.resultats) releves.add(resultat.fil);
    vus.push(...tranche.resultats);
    curseur = tranche.curseur_suivant;
  } while (curseur && pages < 10);
  const autres = vus.filter((r) => /autre compte/.test(r.objet)).length;

  // Un démarcheur écrit après le rattachement : le tri le retient, puis le refuse.
  const demarcheur = preparer("--demarcher", boite);
  const decisionDu = api(`/screener/decisions?${new URLSearchParams({ adresse: demarcheur })}`);
  let attente;
  for (let essai = 0; essai < 100 && !attente; essai += 1) {
    const reponse = await page.request.get(decisionDu);
    if (reponse.ok()) attente = await reponse.json();
    else await pause(100);
  }
  if (!attente) throw new Error("Le démarcheur n’arrive pas au tri.");
  const decision = await page.request.post(api("/screener/decisions"), {
    data: { adresse: demarcheur, decision: "refuse", revision_attendue: attente.revision },
  });
  if (!decision.ok()) throw new Error(`Refus du démarcheur : ${decision.status()}`);
  await page.goto(new URL("/recherche?requete=chaudi%C3%A8re&perimetre=reception", base).href);
  await page.getByRole("button", { name: /Chaudière en panne/ }).waitFor();
  const refusees = page.getByText("Refusé au tri");
  const sans_tri = await refusees.count();
  await page
    .getByRole("checkbox", { name: "Inclure les expéditeurs en attente ou refusés" })
    .check();
  await refusees.first().waitFor();
  const avec_tri = await refusees.count();
  console.log(
    JSON.stringify({
      objet,
      expediteur,
      texte,
      autres,
      pages,
      fils: releves.size,
      sans_tri,
      avec_tri,
    }),
  );
} finally {
  await navigateur.close();
}
