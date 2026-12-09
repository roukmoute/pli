// En ligne, une lettre que la messagerie ne livre pas du premier coup s’affiche sans clic.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { preparerBoite } from "./stockage.mjs";

const base = process.argv[2];
const adresse = preparerBoite();
const navigateur = await ouvrirNavigateur();
try {
  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, adresse, adresse);
  // Lecture d’un contenu : ni préchargement, ni marquage « lu ».
  const contenu = (url) =>
    /^\/api\/v1\/messages\/[^/]+$/.test(url.pathname) && !url.search;
  let lectures = 0;
  page.on("request", (requete) => {
    if (requete.method() === "GET" && contenu(new URL(requete.url())))
      lectures += 1;
  });
  // La première lecture trouve la messagerie injoignable.
  await page.route(
    contenu,
    (route) => route.fulfill({ json: { etat: "indisponible" } }),
    { times: 1 },
  );
  await page.getByRole("button", { name: /Fil hors ligne/ }).click();
  const attente = page.getByText(/Contenu disponible à la reconnexion/);
  await attente.waitFor();
  const attentes = await attente.count();
  await page.getByTitle("Contenu du message").first().waitFor();
  await attente.waitFor({ state: "detached" });
  console.log(JSON.stringify({ attentes, lectures }));
} finally {
  await navigateur.close();
}
