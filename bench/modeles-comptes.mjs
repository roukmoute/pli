// Sonde d’acceptation de la carte « Rédiger à partir d’un modèle » : le serveur assainit le
// HTML d’un modèle, et une autre boîte ne voit, ne modifie ni ne supprime ce modèle.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc } from "./redaction-commune.mjs";

const base = process.argv[2];
const proprietaire = banc("boite");
const autre = banc("boite");
const api = (route) => new URL(`/api/v1${route}`, base).href;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage();
  page.setDefaultTimeout(15000);
  await connecter(page, base, proprietaire, proprietaire);
  const cree = await page.request.post(api("/templates"), {
    data: {
      nom: "Accueil",
      objet: "Bienvenue",
      texte: "Bonjour",
      html: '<p onclick="voler()">Bonjour</p><script>voler()</script><a href="javascript:voler()">lien</a>',
    },
  });
  if (cree.status() !== 201) throw new Error(await cree.text());
  const modele = await cree.json();
  const assaini = Number(
    modele.html.includes("Bonjour") &&
      !/script|onclick|javascript:/i.test(modele.html),
  );

  const intrus = await navigateur.newPage();
  intrus.setDefaultTimeout(15000);
  await connecter(intrus, base, autre, autre);
  const visibles = (await (await intrus.request.get(api("/templates"))).json()).modeles.length;
  const essais = await Promise.all([
    intrus.request.put(api(`/templates/${modele.id}`), { data: { nom: "Volé" } }),
    intrus.request.delete(api(`/templates/${modele.id}`)),
  ]);
  const refus = essais.filter((r) => r.status() === 404).length;
  console.log(JSON.stringify({ assaini, visibles, refus }));
} finally {
  await navigateur.close();
}
