// La loupe propose une liste courte, garde la recherche courante quand une réponse
// plus ancienne arrive en retard, puis ouvre la lettre précise trouvée dans son fil.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./recherche.py", import.meta.url));
const { boite } = JSON.parse(
  execFileSync("python3", ["-B", outil, "--preparer"], { encoding: "utf8" }),
);
const navigateur = await ouvrirNavigateur();
try {
  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, boite, boite);
  await page.getByRole("button", { name: /Relevé n°6/ }).waitFor();
  const recherche = (requete) => (url) =>
    url.pathname === "/api/v1/search" && url.searchParams.get("requete") === requete;
  // La recherche des relevés reste en route jusqu’à l’arrivée de la suivante.
  let liberer;
  const retenue = new Promise((suite) => {
    liberer = suite;
  });
  await page.route(
    recherche("relevé"),
    async (route) => {
      await retenue;
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Rechercher", exact: true }).click();
  const champ = page.getByPlaceholder("Rechercher dans Réception");
  const liste = page.getByRole("list", { name: "Résultats" });
  await champ.fill("relevé");
  await page.getByText("Recherche en cours…").waitFor();
  await champ.fill("cerisier");
  await liste.getByRole("button", { name: /Élagage du cerisier/ }).waitFor();
  const tardive = page.waitForResponse((reponse) => recherche("relevé")(new URL(reponse.url())));
  liberer();
  await tardive;
  await pause(300);
  const apres_retard = await liste.getByRole("button").count();
  const perdus = await liste.getByRole("button", { name: /Relevé/ }).count();
  await page.unrouteAll({ behavior: "wait" });
  // Une nouvelle recherche des six relevés n’en montre que les premiers. Reçus dans la
  // même seconde, ils se départagent par leur fil : n’importe lesquels peuvent venir.
  await champ.fill("relevé");
  await liste.getByRole("button", { name: /Relevé n°/ }).nth(4).waitFor();
  const courte = await liste.getByRole("button").count();
  // Le cerisier n’est que dans la première lettre de son fil : c’est elle qui s’ouvre.
  await champ.fill("cerisier");
  await liste.getByRole("button", { name: /Élagage du cerisier/ }).click();
  await page.waitForURL(/\/fil\/[^/]+\/message\/[^/]+$/);
  const id = decodeURIComponent(new URL(page.url()).pathname.split("/message/")[1]);
  const lettres = page.locator("[data-lettre]");
  await page.locator(`[data-lettre="${id}"]`).waitFor();
  const ids = await lettres.evaluateAll((boutons) => boutons.map((b) => b.dataset.lettre));
  const rang = ids.indexOf(id) + 1;
  const deplie = await lettres
    .nth(rang - 1)
    .evaluate((bouton) => (bouton.getAttribute("aria-expanded") === "true" ? 1 : 0));
  console.log(JSON.stringify({ courte, apres_retard, perdus, rang, deplie }));
} finally {
  await navigateur.close();
}
