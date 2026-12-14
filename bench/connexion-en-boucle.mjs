// Ouvre la page de connexion dans des navigateurs neufs, en boucle, et décrit chaque ouverture
// où le formulaire ne paraît pas. Avec --reseau, un réseau Docker de test est créé puis
// supprimé sans arrêt pendant la boucle : Chromium voit alors changer les interfaces de la
// machine et abandonne ses requêtes en vol (net::ERR_NETWORK_CHANGED), comme quand la recette
// démarre ou arrête un GreenMail.
// Usage : node bench/connexion-en-boucle.mjs <base> [passages] [--reseau]
import { spawn } from "node:child_process";
import { observerChargement, ouvrirNavigateur } from "./navigateur.mjs";

const [base, passages = "100"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const reseau = process.argv.includes("--reseau");

// Le réseau porte le numéro du processus : rien d’autre sur la machine n’est touché.
const bascule = reseau
  ? spawn(
      "bash",
      [
        "-c",
        `trap 'docker network rm pli-boucle-$$ >/dev/null 2>&1; exit' TERM; while :; do
           docker network create pli-boucle-$$ >/dev/null 2>&1
           docker network rm pli-boucle-$$ >/dev/null 2>&1
         done`,
      ],
      { stdio: "ignore" },
    )
  : undefined;

let echecs = 0;
try {
  for (let passage = 1; passage <= Number(passages); passage++) {
    const navigateur = await ouvrirNavigateur();
    try {
      const page = await navigateur.newPage();
      page.setDefaultTimeout(10_000);
      const chargement = observerChargement(page);
      try {
        await page.goto(new URL("/reception", base).href);
        await page.getByLabel("Adresse de messagerie").waitFor();
      } catch (erreur) {
        echecs++;
        console.log(`Passage ${passage} : ${erreur.message.split("\n")[0]}`);
        console.log(await chargement.rapport());
      }
    } finally {
      await navigateur.close();
    }
  }
} finally {
  bascule?.kill("SIGTERM");
}
console.log(JSON.stringify({ passages: Number(passages), echecs }));
if (echecs) process.exitCode = 1;
